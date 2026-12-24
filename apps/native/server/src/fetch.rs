//! Downloading a file that says beforehand which bytes it should have.

use std::path::Path;

use futures_util::StreamExt;
use reqwest::Client;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use crate::error::{Error, Result};

/// Download the file at `url` from GitHub into `into`. It is only good when this gives no error:
/// the file's fingerprint must be `sha256`. `what` names it for the user, and `on_percent` hears
/// how far it is.
pub async fn fetch(
    http: &Client,
    url: &str,
    sha256: &str,
    what: &str,
    into: &Path,
    on_percent: impl Fn(u8),
) -> Result<()> {
    let unreachable = |_| Error::failed(format!("Couldn't reach GitHub to download the {what}."));
    let answer = http.get(url).send().await.map_err(unreachable)?;
    if !answer.status().is_success() {
        let status = answer.status().as_u16();
        return Err(Error::failed(format!("The download failed: the server answered {status}.")));
    }
    let mut file = tokio::fs::File::create(into).await?;
    let (size, mut got, mut hash) = (answer.content_length(), 0, Sha256::new());
    let mut chunks = answer.bytes_stream();
    while let Some(chunk) = chunks.next().await {
        let chunk = chunk.map_err(unreachable)?;
        hash.update(&chunk);
        file.write_all(&chunk).await?;
        got += chunk.len() as u64;
        if let Some(size) = size.filter(|size| *size > 0) {
            on_percent((got * 100 / size).min(99) as u8);
        }
    }
    file.flush().await?;
    if format!("{:x}", hash.finalize()) != sha256 {
        let wrong =
            format!("The downloaded {what} isn't the expected file, so it was thrown away.");
        return Err(Error::failed(wrong));
    }
    Ok(())
}
