//! GraphQL calls to Linear with a personal API key.

use std::sync::LazyLock;
use std::time::Duration;

use serde_json::{Value, json};

const API: &str = "https://api.linear.app/graphql";

static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| crate::http::builder().timeout(Duration::from_secs(30)).build().expect("Linear HTTP client"));

fn rejected() -> anyhow::Error {
    crate::error::auth_required("Linear: the API key was rejected")
}

/// The error for a failed response: a rejected key is something the user can fix.
fn status_error(status: reqwest::StatusCode, message: String) -> anyhow::Error {
    match status {
        reqwest::StatusCode::UNAUTHORIZED => rejected(),
        reqwest::StatusCode::NOT_FOUND => crate::error::not_found(message),
        _ => anyhow::anyhow!(message),
    }
}

/// The GraphQL error code of a response, e.g. `AUTHENTICATION_ERROR`.
fn error_code(v: &Value) -> Option<&str> {
    v["errors"][0]["extensions"]["code"].as_str()
}

/// What to do with a non-2xx response: Linear answers GraphQL errors (a missing issue) with 400 and
/// a body, which the caller reads; a rejected key fails with `AuthRequired`.
fn non_success(status: reqwest::StatusCode, body: String) -> anyhow::Result<String> {
    let v = serde_json::from_str::<Value>(&body).ok();
    if status == reqwest::StatusCode::UNAUTHORIZED || v.as_ref().and_then(error_code) == Some("AUTHENTICATION_ERROR") {
        return Err(rejected());
    }
    if status == reqwest::StatusCode::BAD_REQUEST && v.as_ref().is_some_and(|v| v["errors"].is_array()) {
        return Ok(body);
    }
    let msg = v.as_ref().and_then(|v| v["errors"][0]["message"].as_str().map(str::to_owned)).unwrap_or(body);
    Err(status_error(status, format!("Linear {status}: {}", msg.trim())))
}

/// The whole GraphQL response: `data` can come with `errors` (an issue that does not exist).
pub(super) async fn graphql_raw(key: &str, query: &str, variables: Value) -> anyhow::Result<String> {
    let body = json!({ "query": query, "variables": variables });
    let resp = CLIENT.post(API).header("authorization", key).json(&body).send().await.map_err(|e| {
        let message = format!("Linear: {e}");
        if e.is_timeout() {
            crate::error::timeout(message)
        } else if e.is_connect() {
            crate::error::unavailable(message)
        } else {
            anyhow::anyhow!(message)
        }
    })?;
    let status = resp.status();
    let body = resp.text().await?;
    if status.is_success() { Ok(body) } else { non_success(status, body) }
}

/// The `data` of a GraphQL response; fails when there is none.
pub(super) async fn graphql(key: &str, query: &str, variables: Value) -> anyhow::Result<Value> {
    graphql_data(serde_json::from_str(&graphql_raw(key, query, variables).await?)?)
}

pub(super) fn graphql_data(mut v: Value) -> anyhow::Result<Value> {
    if !v["data"].is_object() {
        if error_code(&v) == Some("AUTHENTICATION_ERROR") {
            return Err(rejected());
        }
        anyhow::bail!("Linear: {}", v["errors"][0]["message"].as_str().unwrap_or("no data"));
    }
    Ok(v["data"].take())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::ErrorCode;

    fn code(e: anyhow::Error) -> ErrorCode {
        crate::api::HarnessError::from(e).code
    }

    #[test]
    fn a_rejected_key_asks_for_a_key() {
        let s = |n: u16| reqwest::StatusCode::from_u16(n).unwrap();
        let auth = json!({ "errors": [{ "message": "Authentication required", "extensions": { "code": "AUTHENTICATION_ERROR" } }] }).to_string();
        assert_eq!(code(non_success(s(400), auth.clone()).unwrap_err()), ErrorCode::AuthRequired);
        assert_eq!(code(non_success(s(401), String::new()).unwrap_err()), ErrorCode::AuthRequired);
        assert_eq!(code(graphql_data(serde_json::from_str(&auth).unwrap()).unwrap_err()), ErrorCode::AuthRequired);
        // GraphQL errors come back as 400 with a body the caller reads.
        let missing = json!({ "errors": [{ "message": "Entity not found: Issue", "path": ["i0"] }], "data": null }).to_string();
        assert_eq!(non_success(s(400), missing.clone()).unwrap(), missing);
        assert_eq!(code(non_success(s(500), "oops".into()).unwrap_err()), ErrorCode::Internal);
    }
}
