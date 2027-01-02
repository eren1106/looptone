//! The server's door, which opens again when it was shut from outside. iOS puts an app to sleep a
//! moment after its music stops with the screen off, and may take its network connections while it
//! sleeps. The app then wakes up with a door nobody can come through.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::serve::Listener;
use tokio::io::{Error, ErrorKind, Result};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;
use tokio::time::{sleep, timeout};

/// Tells the server that the app was asleep.
#[derive(Clone, Default)]
pub struct Wake(Arc<Notify>);

impl Wake {
    pub fn up(&self) {
        self.0.notify_one();
    }
}

pub struct Lasting {
    address: SocketAddr,
    /// None while the address can't be had again.
    door: Option<TcpListener>,
    wake: Wake,
}

impl Lasting {
    pub fn new(door: TcpListener, wake: Wake) -> Result<Lasting> {
        Ok(Lasting { address: door.local_addr()?, door: Some(door), wake })
    }

    async fn reopen(&mut self) {
        // The old one holds the address for as long as it is there.
        self.door = None;
        match TcpListener::bind(self.address).await {
            Ok(door) => self.door = Some(door),
            Err(e) => {
                eprintln!("The Looptone server can't open its port again: {e}");
                sleep(Duration::from_secs(1)).await;
            }
        }
    }

    /// Whether anyone can still come in.
    async fn is_open(&self) -> bool {
        let knock = timeout(Duration::from_millis(500), TcpStream::connect(self.address));
        knock.await.is_ok_and(|answer| answer.is_ok())
    }
}

impl Listener for Lasting {
    type Io = TcpStream;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (TcpStream, SocketAddr) {
        loop {
            let Some(door) = &self.door else {
                self.reopen().await;
                continue;
            };
            let came = tokio::select! {
                came = door.accept() => Some(came),
                () = self.wake.0.notified() => None,
            };
            match came {
                Some(Ok(visitor)) => return visitor,
                // Somebody who left again at once.
                Some(Err(e))
                    if matches!(
                        e.kind(),
                        ErrorKind::ConnectionRefused
                            | ErrorKind::ConnectionAborted
                            | ErrorKind::ConnectionReset
                    ) => {}
                Some(Err(_)) if self.is_open().await => sleep(Duration::from_secs(1)).await,
                None if self.is_open().await => {}
                _ => self.reopen().await,
            }
        }
    }

    fn local_addr(&self) -> Result<SocketAddr> {
        self.door.as_ref().map_or(Err(Error::from(ErrorKind::NotConnected)), |d| d.local_addr())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn lasting() -> Lasting {
        Lasting::new(TcpListener::bind("127.0.0.1:0").await.unwrap(), Wake::default()).unwrap()
    }

    #[tokio::test]
    async fn a_door_that_was_shut_opens_again_at_the_same_address() {
        let mut server = lasting().await;
        let address = server.address;
        server.door = None;
        assert!(!server.is_open().await);
        let visit = tokio::spawn(async move {
            while TcpStream::connect(address).await.is_err() {
                sleep(Duration::from_millis(10)).await;
            }
        });
        timeout(Duration::from_secs(10), server.accept()).await.unwrap();
        visit.await.unwrap();
        assert_eq!(server.local_addr().unwrap(), address);
    }

    #[tokio::test]
    async fn waking_up_leaves_an_open_door_alone() {
        let mut server = lasting().await;
        server.wake.up();
        // The knock that looks whether it is open is the first visitor.
        timeout(Duration::from_secs(10), server.accept()).await.unwrap();
        assert!(server.is_open().await);
    }
}
