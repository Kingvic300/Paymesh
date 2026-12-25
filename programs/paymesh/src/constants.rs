use anchor_lang::prelude::*;

#[constant]
pub const CONFIG_SEED: &[u8] = b"config";

#[constant]
pub const MODEL_SEED: &[u8] = b"model";

#[constant]
pub const VAULT_SEED: &[u8] = b"vault";

#[constant]
pub const SPONSOR_VAULT_SEED: &[u8] = b"sponsor_vault";

#[constant]
pub const ALLOWANCE_SEED: &[u8] = b"allowance";

#[constant]
pub const SESSION_SEED: &[u8] = b"session";

#[constant]
pub const ESCROW_SEED: &[u8] = b"escrow";

#[constant]
pub const MAX_FEE_BPS: u16 = 1_000;

pub const RATE_DENOMINATOR: u128 = 1_000_000;

pub const MAX_ALLOWED_MODELS: usize = 8;

#[constant]
pub const MIN_SESSION_SECS: i64 = 60;

#[constant]
pub const MAX_SESSION_SECS: i64 = 7 * 24 * 60 * 60;

/// Pass as duration_secs to open a session that only ends when it is settled or its owner ends it.
#[constant]
pub const NO_EXPIRY_DURATION: i64 = 0;

/// expires_at of a session with no expiry.
#[constant]
pub const NO_EXPIRY: i64 = i64::MAX;

/// Time the relayer keeps to settle after an owner ends a session.
#[constant]
pub const END_NOTICE_SECS: i64 = 24 * 60 * 60;

#[constant]
pub const MAX_CONCURRENT_SESSIONS: u16 = 4;
