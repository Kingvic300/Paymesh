use anchor_lang::{prelude::Pubkey, InstructionData, ToAccountMetas};
use paymesh::{
    constants::{
        END_NOTICE_SECS, MAX_SESSION_SECS, MIN_SESSION_SECS, NO_EXPIRY, NO_EXPIRY_DURATION,
    },
    errors::PaymeshError,
    instructions::{ModelUsage, SessionEnding},
    state::{Config, Session, Vault},
};
use solana_transaction::{Instruction, InstructionError, TransactionError};

use crate::common::{self, address, pubkey, read, seed_account, Actor, TestEnv};

const MODEL_ID: u16 = 42;
const DEPOSIT: u64 = 1_000;
const RESERVATION: u64 = 300;

struct Fixture {
    env: TestEnv,
    vault: Pubkey,
    session: Pubkey,
}

impl Fixture {
    fn open(duration_secs: i64) -> Self {
        let mut env = common::setup();
        common::init_config(&mut env);
        let mut config = read::<Config>(&env.svm, common::config_pda());
        config.provider = env.key(Actor::Bob);
        seed_account(&mut env.svm, common::config_pda(), &config);
        common::seed_model(&mut env.svm, MODEL_ID);
        let vault = common::funded_vault(&mut env, Actor::Alice, DEPOSIT);
        let session =
            common::open_session(&mut env, Actor::Alice, RESERVATION, duration_secs, MODEL_ID);
        Self {
            env,
            vault,
            session,
        }
    }

    fn expires_at(&self) -> i64 {
        read::<Session>(&self.env.svm, self.session).expires_at
    }

    fn end_ix(&self, who: Actor) -> Instruction {
        Instruction {
            program_id: address(paymesh::id()),
            accounts: paymesh::accounts::EndSession {
                user: self.env.key(who),
                session: self.session,
            }
            .to_account_metas(None),
            data: paymesh::instruction::EndSession {}.data(),
        }
    }

    fn reclaim_ix(&self) -> Instruction {
        Instruction {
            program_id: address(paymesh::id()),
            accounts: paymesh::accounts::ReclaimExpiredSession {
                user: self.env.key(Actor::Alice),
                vault: self.vault,
                session: self.session,
            }
            .to_account_metas(None),
            data: paymesh::instruction::ReclaimExpiredSession {}.data(),
        }
    }

    fn settle_ix(&self) -> Instruction {
        Instruction {
            program_id: address(paymesh::id()),
            accounts: common::with_models(
                paymesh::accounts::SettleSessionUsage {
                    relayer: self.env.key(Actor::Relayer),
                    vault: self.vault,
                    vault_ata: pubkey(self.env.vault_ata(self.vault)),
                    session: self.session,
                    config: common::config_pda(),
                    provider_ata: pubkey(self.env.ata(Actor::Bob)),
                    token_program: pubkey(self.env.token_program),
                    mint: pubkey(self.env.mint),
                    beneficiary: self.env.key(Actor::Alice),
                }
                .to_account_metas(None),
                &[MODEL_ID],
            ),
            data: paymesh::instruction::SettleSessionUsage {
                usage: vec![ModelUsage {
                    model_id: MODEL_ID,
                    prompt_tokens: 0,
                    completion_tokens: 0,
                }],
            }
            .data(),
        }
    }

    fn end(&mut self) {
        let ix = self.end_ix(Actor::Alice);
        self.env.send(Actor::Alice, ix).unwrap();
    }

    fn assert_error(&mut self, who: Actor, ix: Instruction, error: PaymeshError) {
        let before = self.env.svm.get_account(&address(self.session));
        let failure = self.env.send(who, ix).unwrap_err();
        assert_eq!(
            failure.err,
            TransactionError::InstructionError(0, InstructionError::Custom(u32::from(error))),
            "{}",
            failure.meta.pretty_logs()
        );
        assert_eq!(self.env.svm.get_account(&address(self.session)), before);
    }

    fn released(&self) {
        let vault = read::<Vault>(&self.env.svm, self.vault);
        assert_eq!(vault.balance, DEPOSIT);
        assert_eq!(vault.total_reserved, 0);
        assert!(self
            .env
            .svm
            .get_account(&address(self.session))
            .is_none_or(|account| account.lamports == 0));
        common::assert_vault_matches_ata(&self.env, self.vault);
    }
}

#[test]
fn zero_duration_opens_a_session_with_no_expiry() {
    let fixture = Fixture::open(NO_EXPIRY_DURATION);
    assert_eq!(fixture.expires_at(), NO_EXPIRY);
    let vault = read::<Vault>(&fixture.env.svm, fixture.vault);
    assert_eq!(vault.total_reserved, RESERVATION);
}

#[test]
fn a_session_with_no_expiry_still_settles_long_after_the_old_maximum() {
    let mut fixture = Fixture::open(NO_EXPIRY_DURATION);
    common::warp(&mut fixture.env, MAX_SESSION_SECS * 100);
    let ix = fixture.settle_ix();
    fixture.env.send(Actor::Relayer, ix).unwrap();
    fixture.released();
}

#[test]
fn a_session_with_no_expiry_cannot_be_reclaimed_without_ending_it() {
    let mut fixture = Fixture::open(NO_EXPIRY_DURATION);
    common::warp(&mut fixture.env, MAX_SESSION_SECS * 100);
    let ix = fixture.reclaim_ix();
    fixture.assert_error(Actor::Alice, ix, PaymeshError::SessionNotExpired);
}

#[test]
fn ending_starts_the_notice_period() {
    let mut fixture = Fixture::open(NO_EXPIRY_DURATION);
    let now = fixture.env.now();
    let before = read::<Session>(&fixture.env.svm, fixture.session);
    let ix = fixture.end_ix(Actor::Alice);
    let metadata = fixture.env.send(Actor::Alice, ix).unwrap();
    let after = read::<Session>(&fixture.env.svm, fixture.session);
    assert_eq!(after.expires_at, now + END_NOTICE_SECS);
    // Nothing else about the session moves, and the money stays locked for the relayer.
    assert_eq!(after.reserved_amount, before.reserved_amount);
    assert_eq!(after.relayer, before.relayer);
    assert_eq!(after.beneficiary, before.beneficiary);
    assert_eq!(after.allowed_models, before.allowed_models);
    let vault = read::<Vault>(&fixture.env.svm, fixture.vault);
    assert_eq!(vault.total_reserved, RESERVATION);
    let events = common::events::<SessionEnding>(&metadata);
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].session, fixture.session);
    assert_eq!(events[0].expires_at, now + END_NOTICE_SECS);
}

#[test]
fn the_relayer_can_settle_until_the_notice_runs_out() {
    let mut fixture = Fixture::open(NO_EXPIRY_DURATION);
    fixture.end();
    common::warp(&mut fixture.env, END_NOTICE_SECS);
    let ix = fixture.settle_ix();
    fixture.env.send(Actor::Relayer, ix).unwrap();
    fixture.released();
}

#[test]
fn the_owner_can_reclaim_only_after_the_notice() {
    let mut fixture = Fixture::open(NO_EXPIRY_DURATION);
    fixture.end();
    common::warp(&mut fixture.env, END_NOTICE_SECS);
    let ix = fixture.reclaim_ix();
    fixture.assert_error(Actor::Alice, ix, PaymeshError::SessionNotExpired);
    common::warp(&mut fixture.env, 1);
    let ix = fixture.settle_ix();
    fixture.assert_error(Actor::Relayer, ix, PaymeshError::SessionExpired);
    let ix = fixture.reclaim_ix();
    fixture.env.send(Actor::Alice, ix).unwrap();
    fixture.released();
}

#[test]
fn ending_twice_does_not_restart_the_notice() {
    let mut fixture = Fixture::open(NO_EXPIRY_DURATION);
    fixture.end();
    let first = fixture.expires_at();
    common::warp(&mut fixture.env, 3_600);
    fixture.end();
    assert_eq!(fixture.expires_at(), first);
}

#[test]
fn ending_never_extends_a_session() {
    let mut fixture = Fixture::open(MIN_SESSION_SECS);
    let expires_at = fixture.expires_at();
    fixture.end();
    assert_eq!(fixture.expires_at(), expires_at);
    common::warp(&mut fixture.env, MIN_SESSION_SECS + 1);
    fixture.end();
    assert_eq!(fixture.expires_at(), expires_at);
}

#[test]
fn ending_shortens_a_long_session() {
    let mut fixture = Fixture::open(MAX_SESSION_SECS);
    let now = fixture.env.now();
    fixture.end();
    assert_eq!(fixture.expires_at(), now + END_NOTICE_SECS);
}

#[test]
fn only_the_owner_can_end_a_session() {
    let mut fixture = Fixture::open(NO_EXPIRY_DURATION);
    for who in [Actor::Bob, Actor::Relayer] {
        let ix = fixture.end_ix(who);
        fixture.assert_error(who, ix, PaymeshError::Unauthorized);
    }
}

#[test]
fn ending_works_while_the_protocol_is_paused() {
    let mut fixture = Fixture::open(NO_EXPIRY_DURATION);
    let mut config = read::<Config>(&fixture.env.svm, common::config_pda());
    config.paused = true;
    seed_account(&mut fixture.env.svm, common::config_pda(), &config);
    fixture.end();
    common::warp(&mut fixture.env, END_NOTICE_SECS + 1);
    let ix = fixture.reclaim_ix();
    fixture.env.send(Actor::Alice, ix).unwrap();
    fixture.released();
}
