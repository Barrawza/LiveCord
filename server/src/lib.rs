//! Discord-lite server: REST + WebSocket chat backend (axum + SQLite).

pub mod admin;
pub mod db;
pub mod error;
pub mod routes;
pub mod social;
pub mod state;
pub mod ws;

pub use routes::router;
pub use state::AppState;
