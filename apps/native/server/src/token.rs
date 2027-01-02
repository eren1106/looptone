//! On a phone any app can connect to 127.0.0.1, so there the server starts with a secret key and
//! refuses requests that don't carry it. The app opens the page once at /?token=<key>; the server
//! answers with a cookie and sends the page on without the key in its address, and from then on
//! every request of that page carries the cookie. The iPhone's own player has no cookies, so it
//! asks for each song with the key in its address. Without a key, as on a computer, every request
//! passes.

use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::header::{COOKIE, LOCATION, SET_COOKIE};
use axum::http::{Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use url::form_urlencoded;
use uuid::Uuid;

const NAME: &str = "looptone_token";

/// A key nobody can guess: 122 random bits.
pub fn new_token() -> String {
    Uuid::new_v4().simple().to_string()
}

/// Equal texts take the same time to compare, so the key can't be guessed a letter at a time.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |diff, (a, b)| diff | (a ^ b)) == 0
}

pub async fn require(State(token): State<Arc<str>>, request: Request, next: Next) -> Response {
    let cookies = request.headers().get(COOKIE).and_then(|c| c.to_str().ok()).unwrap_or_default();
    let mut cookies = cookies.split(';').filter_map(|cookie| cookie.trim().split_once('='));
    if cookies.any(|(name, value)| name == NAME && same(value, &token)) {
        return next.run(request).await;
    }
    let query: Vec<_> =
        form_urlencoded::parse(request.uri().query().unwrap_or_default().as_bytes()).collect();
    let given = query.iter().any(|(name, value)| name == "token" && same(value, &token));
    if request.method() != Method::GET || !given {
        return (StatusCode::FORBIDDEN, "This Looptone server only answers its own app.")
            .into_response();
    }
    if request.uri().path().starts_with("/stream/") {
        return next.run(request).await;
    }
    let rest = query.iter().filter(|(name, _)| name != "token");
    let rest = form_urlencoded::Serializer::new(String::new()).extend_pairs(rest).finish();
    let page = request.uri().path().to_owned() + if rest.is_empty() { "" } else { "?" } + &rest;
    let cookie = format!("{NAME}={token}; Path=/; HttpOnly; SameSite=Strict");
    (StatusCode::FOUND, [(LOCATION, page), (SET_COOKIE, cookie)]).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::routing::get;
    use axum::{middleware, Router};
    use tower::ServiceExt;

    async fn ask(path: &str, cookie: &str) -> Response {
        let guard = middleware::from_fn_with_state(Arc::from("mock-key"), require);
        let app = Router::new()
            .route("/", get(|| async { "page" }))
            .route("/stream/{id}", get(|| async { "song" }));
        let app = app.layer(guard);
        let request = Request::get(path).header(COOKIE, cookie).body(Body::empty()).unwrap();
        app.oneshot(request).await.unwrap()
    }

    #[tokio::test]
    async fn only_requests_with_the_key_pass() {
        assert_eq!(ask("/", "other=1; looptone_token=mock-key").await.status(), 200);
        for (path, cookie) in [("/", ""), ("/?token=wrong", ""), ("/", "looptone_token=mock-kez")] {
            assert_eq!(ask(path, cookie).await.status(), 403, "{path} {cookie}");
        }
    }

    #[tokio::test]
    async fn the_key_in_the_address_becomes_a_cookie_and_leaves_the_address() {
        let answer = ask("/?token=mock-key&tab=home", "").await;
        assert_eq!(
            (answer.status().as_u16(), &answer.headers()[LOCATION]),
            (302, &"/?tab=home".parse().unwrap())
        );
        let cookie = answer.headers()[SET_COOKIE].to_str().unwrap();
        assert_eq!(cookie, "looptone_token=mock-key; Path=/; HttpOnly; SameSite=Strict");
        assert_eq!(ask("/?token=mock-key", "").await.headers()[LOCATION], "/");
    }

    #[tokio::test]
    async fn a_song_is_sent_to_a_player_that_gives_the_key_each_time() {
        assert_eq!(ask("/stream/mock?token=mock-key", "").await.status(), 200);
        assert_eq!(ask("/stream/mock?token=wrong", "").await.status(), 403);
    }
}
