//! What can go wrong, and how the page hears of it: `{"error": "…"}` with a status.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

use crate::link::LinkProblem;

pub type Result<T, E = Error> = std::result::Result<T, E>;

/// Not a `std::error::Error` itself, so that `?` can turn every other error into one.
#[derive(Clone, Debug, PartialEq)]
pub enum Error {
    /// The request is wrong, or names something that is not there.
    Refused(StatusCode, String),
    /// A pasted link Looptone can't use.
    Link(LinkProblem),
    /// Something behind the server failed: YouTube, yt-dlp, the disk.
    Failed(String),
    /// YouTube turned a request down (403 or 429). The same request may work a little later.
    TurnedAway(String),
}

impl Error {
    pub fn failed(message: impl Into<String>) -> Error {
        Error::Failed(message.into())
    }

    /// "Bad song": a body or a parameter with the wrong shape.
    pub fn bad(what: &str) -> Error {
        Error::Refused(StatusCode::BAD_REQUEST, format!("Bad {what}"))
    }

    pub fn missing(message: &str) -> Error {
        Error::Refused(StatusCode::NOT_FOUND, message.into())
    }

    pub fn message(&self) -> &str {
        match self {
            Error::Refused(_, message) | Error::Failed(message) | Error::TurnedAway(message) => {
                message
            }
            Error::Link(problem) => problem.text(),
        }
    }
}

impl<E: std::error::Error> From<E> for Error {
    fn from(e: E) -> Error {
        Error::Failed(e.to_string())
    }
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let status = match &self {
            Error::Refused(status, _) => *status,
            Error::Link(problem) => match problem {
                LinkProblem::Mix | LinkProblem::Liked | LinkProblem::OtherLink => {
                    StatusCode::BAD_REQUEST
                }
                LinkProblem::Private => StatusCode::FORBIDDEN,
                LinkProblem::NoPlaylist | LinkProblem::NoSong => StatusCode::NOT_FOUND,
                LinkProblem::Empty => StatusCode::UNPROCESSABLE_ENTITY,
                LinkProblem::Youtube => StatusCode::BAD_GATEWAY,
            },
            Error::Failed(message) | Error::TurnedAway(message) => {
                eprintln!("{message}");
                StatusCode::BAD_GATEWAY
            }
        };
        let body = match &self {
            Error::Link(problem) => json!({ "error": problem.text(), "problem": problem }),
            other => json!({ "error": other.message() }),
        };
        (status, Json(body)).into_response()
    }
}
