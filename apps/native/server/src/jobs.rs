//! Work that several requests can ask for at once, done once.

use std::collections::HashMap;
use std::future::Future;
use std::hash::Hash;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use futures_util::future::{BoxFuture, FutureExt, Shared};
use tokio_util::sync::CancellationToken;

use crate::error::{Error, Result};

/// The value behind a lock. A panic while it was held changes nothing here.
pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A download that runs: how far it is, and a way to stop it.
#[derive(Default)]
pub struct Transfer {
    percent: AtomicU8,
    stop: CancellationToken,
}

impl Transfer {
    pub fn percent(&self) -> u8 {
        self.percent.load(Ordering::Relaxed)
    }

    pub fn set_percent(&self, percent: u8) {
        self.percent.store(percent, Ordering::Relaxed);
    }

    pub fn stop(&self) {
        self.stop.cancel();
    }

    pub fn is_stopped(&self) -> bool {
        self.stop.is_cancelled()
    }

    /// Waits until somebody stops it.
    pub async fn stopped(&self) {
        self.stop.cancelled().await;
    }
}

type Running<K, V> = Arc<Mutex<HashMap<K, Shared<BoxFuture<'static, Result<V>>>>>>;

/// One job per key at a time. Whoever asks while it runs gets its answer.
pub struct Jobs<K, V>(Running<K, V>);

impl<K, V> Default for Jobs<K, V> {
    fn default() -> Jobs<K, V> {
        Jobs(Arc::default())
    }
}

/// Takes a job off the list when it ends, also when it ends in a panic.
struct Ending<K: Eq + Hash, V>(Running<K, V>, K);

impl<K: Eq + Hash, V> Drop for Ending<K, V> {
    fn drop(&mut self) {
        lock(&self.0).remove(&self.1);
    }
}

impl<K, V> Jobs<K, V>
where
    K: Eq + Hash + Clone + Send + 'static,
    V: Clone + Send + Sync + 'static,
{
    /// The answer of the job that runs for `key`, or of `job` when none does. A job runs to its end
    /// even when nobody waits for it any more.
    pub async fn run(
        &self,
        key: K,
        job: impl Future<Output = Result<V>> + Send + 'static,
    ) -> Result<V> {
        let answer = {
            let mut running = lock(&self.0);
            match running.get(&key) {
                Some(answer) => answer.clone(),
                None => {
                    let ending = Ending(self.0.clone(), key.clone());
                    let task = tokio::spawn(async move {
                        let _ending = ending;
                        job.await
                    });
                    let answer =
                        task.map(|a| a.unwrap_or_else(|e| Err(Error::failed(e.to_string()))));
                    let answer = answer.boxed().shared();
                    running.insert(key, answer.clone());
                    answer
                }
            }
        };
        answer.await
    }
}

/// Answers that stay good for a while. A failure is not kept.
pub struct Kept<V> {
    jobs: Jobs<String, V>,
    answers: Arc<Mutex<HashMap<String, (Instant, V)>>>,
    keep: Duration,
}

impl<V: Clone + Send + Sync + 'static> Kept<V> {
    pub fn new(keep: Duration) -> Kept<V> {
        Kept { jobs: Jobs::default(), answers: Arc::default(), keep }
    }

    pub async fn get(
        &self,
        key: &str,
        make: impl Future<Output = Result<V>> + Send + 'static,
    ) -> Result<V> {
        if let Some((made, answer)) = lock(&self.answers).get(key) {
            if made.elapsed() < self.keep {
                return Ok(answer.clone());
            }
        }
        let (answers, name) = (self.answers.clone(), key.to_owned());
        let job = async move {
            let answer = make.await?;
            lock(&answers).insert(name, (Instant::now(), answer.clone()));
            Ok(answer)
        };
        self.jobs.run(key.to_owned(), job).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU32;

    #[tokio::test]
    async fn everybody_who_asks_at_once_shares_one_job() {
        let jobs: Jobs<u8, u32> = Jobs::default();
        let runs = Arc::new(AtomicU32::new(0));
        let job = || {
            let runs = runs.clone();
            async move {
                tokio::task::yield_now().await;
                Ok(runs.fetch_add(1, Ordering::SeqCst))
            }
        };
        let (a, b, other) =
            tokio::join!(jobs.run(1, job()), jobs.run(1, job()), jobs.run(2, job()));
        assert_eq!(a, b);
        assert_ne!(a, other);
        assert_eq!(jobs.run(1, job()).await, Ok(2));
    }

    #[tokio::test]
    async fn a_job_that_panics_fails_and_the_next_one_runs() {
        let jobs: Jobs<u8, u32> = Jobs::default();
        assert!(jobs.run(1, async { panic!("mock") }).await.is_err());
        assert_eq!(jobs.run(1, async { Ok(5) }).await, Ok(5));
    }

    #[tokio::test]
    async fn a_job_goes_on_when_the_one_who_asked_leaves() {
        let jobs: Jobs<u8, u32> = Jobs::default();
        let (done, wait) = tokio::sync::oneshot::channel();
        let job = async move {
            tokio::task::yield_now().await;
            let _ = done.send(());
            Ok(1)
        };
        assert!(jobs.run(1, job).now_or_never().is_none());
        wait.await.unwrap();
    }

    #[tokio::test]
    async fn answers_are_kept_and_failures_are_not() {
        let kept: Kept<u32> = Kept::new(Duration::from_secs(60));
        assert!(kept.get("a", async { Err(Error::failed("no")) }).await.is_err());
        assert_eq!(kept.get("a", async { Ok(1) }).await, Ok(1));
        assert_eq!(kept.get("a", async { Ok(2) }).await, Ok(1));
        let brief: Kept<u32> = Kept::new(Duration::ZERO);
        assert_eq!(brief.get("a", async { Ok(1) }).await, Ok(1));
        assert_eq!(brief.get("a", async { Ok(2) }).await, Ok(2));
    }
}
