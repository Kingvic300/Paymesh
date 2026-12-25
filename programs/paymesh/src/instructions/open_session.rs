use anchor_lang::prelude::*;

use crate::{
    constants::{
        CONFIG_SEED, MAX_SESSION_SECS, MIN_SESSION_SECS, NO_EXPIRY, NO_EXPIRY_DURATION,
        SESSION_SEED, VAULT_SEED,
    },
    errors::PaymeshError,
    state::{Config, PayerKind, Session, Vault},
    utils::{load_model, validate_model_ids},
};

#[derive(Accounts)]
#[instruction(session_id: u64)]
pub struct OpenSession<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(
        mut,
        seeds = [VAULT_SEED, vault.owner.as_ref(), vault.mint.as_ref()],
        bump = vault.bump
    )]
    pub vault: Account<'info, Vault>,
    #[account(
        init,
        payer = user,
        space = 8 + Session::INIT_SPACE,
        seeds = [SESSION_SEED, vault.key().as_ref(), &session_id.to_le_bytes()],
        bump
    )]
    pub session: Account<'info, Session>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    pub system_program: Program<'info, System>,
    // Remaining accounts: one Model PDA per entry in model_ids, in the same order.
}

pub fn handler<'info>(
    ctx: Context<'info, OpenSession<'info>>,
    session_id: u64,
    reserved_amount: u64,
    relayer: Pubkey,
    duration_secs: i64,
    model_ids: Vec<u16>,
) -> Result<()> {
    require!(!ctx.accounts.config.paused, PaymeshError::ProtocolPaused);
    let vault = &mut ctx.accounts.vault;
    require_keys_eq!(
        ctx.accounts.user.key(),
        vault.owner,
        PaymeshError::Unauthorized
    );
    require!(reserved_amount > 0, PaymeshError::ZeroAmount);

    let available = vault
        .balance
        .checked_sub(vault.total_reserved)
        .ok_or(PaymeshError::MathOverflow)?;
    require!(
        reserved_amount <= available,
        PaymeshError::InsufficientUnreservedBalance
    );
    require_eq!(
        session_id,
        vault.session_counter,
        PaymeshError::SessionIdMismatch
    );
    require!(
        duration_secs == NO_EXPIRY_DURATION
            || (MIN_SESSION_SECS..=MAX_SESSION_SECS).contains(&duration_secs),
        PaymeshError::InvalidDuration
    );

    let total_reserved = vault
        .total_reserved
        .checked_add(reserved_amount)
        .ok_or(PaymeshError::MathOverflow)?;
    let session_counter = vault
        .session_counter
        .checked_add(1)
        .ok_or(PaymeshError::MathOverflow)?;
    let expires_at = if duration_secs == NO_EXPIRY_DURATION {
        NO_EXPIRY
    } else {
        Clock::get()?
            .unix_timestamp
            .checked_add(duration_secs)
            .ok_or(PaymeshError::MathOverflow)?
    };

    validate_model_ids(&model_ids)?;
    require!(
        ctx.remaining_accounts.len() == model_ids.len(),
        PaymeshError::ModelNotFound
    );
    for (info, model_id) in ctx.remaining_accounts.iter().zip(&model_ids) {
        let model = load_model(info, *model_id, ctx.program_id)?;
        require!(model.is_active, PaymeshError::ModelInactive);
    }

    ctx.accounts.session.set_inner(Session {
        payer_account: vault.key(),
        payer_kind: PayerKind::Vault,
        beneficiary: vault.owner,
        relayer,
        reserved_amount,
        session_id,
        expires_at,
        bump: ctx.bumps.session,
        allowed_models: model_ids.clone(),
    });
    vault.total_reserved = total_reserved;
    vault.session_counter = session_counter;

    emit!(SessionOpened {
        session: ctx.accounts.session.key(),
        payer_account: vault.key(),
        session_id,
        beneficiary: vault.owner,
        relayer,
        reserved_amount,
        expires_at,
        model_ids,
    });
    Ok(())
}

#[event]
pub struct SessionOpened {
    pub session: Pubkey,
    pub payer_account: Pubkey,
    pub session_id: u64,
    pub beneficiary: Pubkey,
    pub relayer: Pubkey,
    pub reserved_amount: u64,
    pub expires_at: i64,
    pub model_ids: Vec<u16>,
}
