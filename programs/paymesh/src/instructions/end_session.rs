use anchor_lang::prelude::*;

use crate::{
    constants::{END_NOTICE_SECS, SESSION_SEED},
    errors::PaymeshError,
    state::Session,
};

// Ending is an exit path like reclaim, so it works while the protocol is paused.
// Owners of a session with no expiry need it to get the reservation back if the relayer disappears.
#[derive(Accounts)]
pub struct EndSession<'info> {
    pub user: Signer<'info>,
    #[account(
        mut,
        seeds = [SESSION_SEED, session.payer_account.as_ref(), &session.session_id.to_le_bytes()],
        bump = session.bump,
        constraint = session.beneficiary == user.key() @ PaymeshError::Unauthorized
    )]
    pub session: Account<'info, Session>,
}

/// Brings expiry forward to the end of the notice period. The relayer can still settle what was used
/// until then; after that the owner can reclaim. Never extends a session, so it is safe to repeat.
pub fn handle_end_session(ctx: Context<EndSession>) -> Result<()> {
    let notice_ends = Clock::get()?
        .unix_timestamp
        .checked_add(END_NOTICE_SECS)
        .ok_or(PaymeshError::MathOverflow)?;
    let session = &mut ctx.accounts.session;
    session.expires_at = session.expires_at.min(notice_ends);

    emit!(SessionEnding {
        session: session.key(),
        beneficiary: session.beneficiary,
        expires_at: session.expires_at,
    });
    Ok(())
}

#[event]
pub struct SessionEnding {
    pub session: Pubkey,
    pub beneficiary: Pubkey,
    pub expires_at: i64,
}
