//! StrikeBoard — devnet technical demo. Test tokens have no value. No real-money markets.
//!
//! Short-duration parimutuel YES/NO markets on "will <feed> be strictly above <strike> at <expiry>?",
//! settled permissionlessly from a Pyth `PriceUpdateV2` account. Fully collateralized, native SOL
//! (lamports) held in a per-market system-owned vault PDA. No leverage, no fees.

use anchor_lang::prelude::*;
use anchor_lang::system_program::{self, Transfer};
use pyth_solana_receiver_sdk::price_update::{PriceUpdateV2, VerificationLevel};

pub mod math;

declare_id!("CRzXCg7zUqb7jNzhDMQmcvaTxiYgAxJDPSEKmveeUwKf");

/// Minimum bet / seed size: 0.001 SOL.
pub const MIN_BUY_LAMPORTS: u64 = 1_000_000;
/// Max distance between market creation and expiry.
pub const MAX_EXPIRY_HORIZON_SECS: i64 = 7 * 24 * 60 * 60;
pub const MIN_SETTLE_WINDOW_SECS: u32 = 30;
pub const MAX_SETTLE_WINDOW_SECS: u32 = 3600;
/// After `expiry_ts + settle_window_secs + VOID_GRACE_SECS` an unresolved market can be voided by anyone.
pub const VOID_GRACE_SECS: i64 = 3600;
pub const MAX_SYMBOL_LEN: usize = 16;
pub const MAX_ABS_EXPO: i32 = 18;

/// Official Pyth Solana Receiver programs whose `PriceUpdateV2` accounts `resolve` accepts.
/// Nothing else is trusted: the owner check is what guarantees the account was written by Pyth's
/// receiver after Wormhole verification (and `verification_level == Full` is still required).
///  - `rec5EKMG…`: Pyth "Core" receiver (owner of push-oracle `pythWSnsw…` feeds and Hermes-posted updates).
///  - `rec2HHDD…`: Pyth "Core Compatible" receiver (owner of push-oracle `pyt2F414…` feeds; same layout).
pub const PYTH_RECEIVER_CORE: Pubkey = pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
pub const PYTH_RECEIVER_COMPAT: Pubkey = pubkey!("rec2HHDDnjLfj4kE7VyEtFA1HPGQLK33259532cRyHp");
pub const ALLOWED_PYTH_RECEIVERS: [Pubkey; 2] = [PYTH_RECEIVER_CORE, PYTH_RECEIVER_COMPAT];

/// Reject a settlement price whose Pyth confidence interval is wider than this (basis points of price).
/// 100 bps = 1%. Observed devnet SOL/BTC/ETH conf is ~0.01-0.1%. If every in-window update is too wide the
/// market cannot resolve and falls through to `void_market` (full refunds).
pub const MAX_CONF_BPS: u64 = 100;

pub const CONFIG_SEED: &[u8] = b"config";
pub const MARKET_SEED: &[u8] = b"market";
pub const VAULT_SEED: &[u8] = b"vault";
pub const POSITION_SEED: &[u8] = b"position";

#[program]
pub mod strikeboard {
    use super::*;

    pub fn initialize_config(ctx: Context<InitializeConfig>) -> Result<()> {
        let config = &mut ctx.accounts.config;
        config.admin = ctx.accounts.admin.key();
        config.market_count = 0;
        config.paused = false;
        config.bump = ctx.bumps.config;
        Ok(())
    }

    /// Admin-only kill switch for *new* markets and buys. Never blocks resolve / void / claim.
    pub fn set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
        ctx.accounts.config.paused = paused;
        Ok(())
    }

    pub fn create_market(ctx: Context<CreateMarket>, params: CreateMarketParams) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let config = &mut ctx.accounts.config;
        require!(!config.paused, StrikeError::Paused);
        require!(params.close_ts > now, StrikeError::InvalidCloseTime);
        require!(params.expiry_ts >= params.close_ts, StrikeError::InvalidExpiryTime);
        require!(
            params.expiry_ts - now <= MAX_EXPIRY_HORIZON_SECS,
            StrikeError::ExpiryTooFar
        );
        require!(
            (MIN_SETTLE_WINDOW_SECS..=MAX_SETTLE_WINDOW_SECS).contains(&params.settle_window_secs),
            StrikeError::InvalidSettleWindow
        );
        require!(
            !params.symbol.is_empty() && params.symbol.len() <= MAX_SYMBOL_LEN,
            StrikeError::InvalidSymbol
        );
        require!(params.strike_price > 0, StrikeError::InvalidStrike);
        require!(
            params.strike_expo.abs() <= MAX_ABS_EXPO,
            StrikeError::InvalidStrike
        );
        for seed in [params.seed_yes, params.seed_no] {
            require!(
                seed == 0 || seed >= MIN_BUY_LAMPORTS,
                StrikeError::AmountTooSmall
            );
        }

        let market_id = config.market_count;
        config.market_count = market_id.checked_add(1).ok_or(StrikeError::MathOverflow)?;

        let market_key = ctx.accounts.market.key();
        let market = &mut ctx.accounts.market;
        market.id = market_id;
        market.creator = ctx.accounts.creator.key();
        market.feed_id = params.feed_id;
        market.symbol = params.symbol.clone();
        market.strike_price = params.strike_price;
        market.strike_expo = params.strike_expo;
        market.close_ts = params.close_ts;
        market.expiry_ts = params.expiry_ts;
        market.settle_window_secs = params.settle_window_secs;
        market.yes_pool = params.seed_yes;
        market.no_pool = params.seed_no;
        market.status = MarketStatus::Open;
        market.outcome = Outcome::Undecided;
        market.settled_price = 0;
        market.settled_expo = 0;
        market.settled_publish_time = 0;
        market.settled_receiver = Pubkey::default();
        market.created_ts = now;
        market.bump = ctx.bumps.market;
        market.vault_bump = ctx.bumps.vault;

        // Fund the vault with its rent-exempt minimum (not part of any pool) so it can never be
        // drained below rent exemption by claims — this keeps rounding dust and the rent reserve in it.
        let rent_min = Rent::get()?.minimum_balance(0);
        let seed_total = params
            .seed_yes
            .checked_add(params.seed_no)
            .ok_or(StrikeError::MathOverflow)?;
        let deposit = rent_min
            .saturating_sub(ctx.accounts.vault.lamports())
            .checked_add(seed_total)
            .ok_or(StrikeError::MathOverflow)?;
        if deposit > 0 {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.creator.to_account_info(),
                        to: ctx.accounts.vault.to_account_info(),
                    },
                ),
                deposit,
            )?;
        }

        let position = &mut ctx.accounts.creator_position;
        position.market = market_key;
        position.owner = ctx.accounts.creator.key();
        position.yes_amount = params.seed_yes;
        position.no_amount = params.seed_no;
        position.claimed = false;
        position.bump = ctx.bumps.creator_position;

        emit!(MarketCreated {
            market: market_key,
            market_id,
            creator: market.creator,
            feed_id: market.feed_id,
            symbol: market.symbol.clone(),
            strike_price: market.strike_price,
            strike_expo: market.strike_expo,
            close_ts: market.close_ts,
            expiry_ts: market.expiry_ts,
            settle_window_secs: market.settle_window_secs,
            seed_yes: params.seed_yes,
            seed_no: params.seed_no,
        });
        Ok(())
    }

    pub fn buy(ctx: Context<Buy>, side: Side, amount: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(!ctx.accounts.config.paused, StrikeError::Paused);
        let market = &mut ctx.accounts.market;
        require!(market.status == MarketStatus::Open, StrikeError::MarketNotOpen);
        require!(now < market.close_ts, StrikeError::TradingClosed);
        require!(amount >= MIN_BUY_LAMPORTS, StrikeError::AmountTooSmall);

        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.user.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                },
            ),
            amount,
        )?;

        let position = &mut ctx.accounts.position;
        if position.owner == Pubkey::default() {
            position.market = market.key();
            position.owner = ctx.accounts.user.key();
            position.bump = ctx.bumps.position;
        }
        match side {
            Side::Yes => {
                market.yes_pool = market.yes_pool.checked_add(amount).ok_or(StrikeError::MathOverflow)?;
                position.yes_amount = position.yes_amount.checked_add(amount).ok_or(StrikeError::MathOverflow)?;
            }
            Side::No => {
                market.no_pool = market.no_pool.checked_add(amount).ok_or(StrikeError::MathOverflow)?;
                position.no_amount = position.no_amount.checked_add(amount).ok_or(StrikeError::MathOverflow)?;
            }
        }

        emit!(Bought {
            market: market.key(),
            user: ctx.accounts.user.key(),
            side,
            amount,
            yes_pool: market.yes_pool,
            no_pool: market.no_pool,
        });
        Ok(())
    }

    /// Permissionless settlement from a Pyth `PriceUpdateV2` account owned by one of the official
    /// receivers in `ALLOWED_PYTH_RECEIVERS` (a free sponsored push-feed account, or an update posted
    /// from Hermes). Freshness is validated against the market's settlement window — NOT against the
    /// current clock — so resolve can happen any time after expiry with an update whose
    /// publish_time lies in [expiry_ts, expiry_ts + settle_window_secs].
    pub fn resolve(ctx: Context<Resolve>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        require!(market.status == MarketStatus::Open, StrikeError::MarketNotOpen);
        require!(now >= market.expiry_ts, StrikeError::NotExpired);

        // 1. Owner allowlist (replaces Account<PriceUpdateV2>'s single-owner check).
        let info = &ctx.accounts.price_update;
        let receiver = *info.owner;
        require!(
            ALLOWED_PYTH_RECEIVERS.contains(&receiver),
            StrikeError::PriceAccountNotOwnedByReceiver
        );
        // 2. Discriminator + borsh layout (try_deserialize checks the 8-byte discriminator).
        let update = {
            let data = info.try_borrow_data()?;
            PriceUpdateV2::try_deserialize(&mut &data[..])?
        };
        require!(
            update.verification_level == VerificationLevel::Full,
            StrikeError::PriceNotFullyVerified
        );
        let msg = &update.price_message;
        require!(msg.feed_id == market.feed_id, StrikeError::FeedIdMismatch);
        let window_end = market
            .expiry_ts
            .checked_add(market.settle_window_secs as i64)
            .ok_or(StrikeError::MathOverflow)?;
        require!(
            msg.publish_time >= market.expiry_ts && msg.publish_time <= window_end,
            StrikeError::PublishTimeOutsideWindow
        );

        require!(msg.price > 0, StrikeError::InvalidPrice);
        require!(
            math::conf_within_bps(msg.price, msg.conf, MAX_CONF_BPS),
            StrikeError::PriceConfidenceTooWide
        );

        let above = math::price_strictly_above(
            msg.price,
            msg.exponent,
            market.strike_price,
            market.strike_expo,
        )?;
        let outcome = if above { Outcome::Yes } else { Outcome::No };

        market.settled_price = msg.price;
        market.settled_expo = msg.exponent;
        market.settled_publish_time = msg.publish_time;
        market.settled_receiver = receiver;

        let winning_pool = match outcome {
            Outcome::Yes => market.yes_pool,
            _ => market.no_pool,
        };
        if winning_pool == 0 {
            market.status = MarketStatus::Voided;
            market.outcome = outcome;
            emit!(Voided {
                market: market.key(),
                reason: VoidReason::NoWinners,
            });
        } else {
            market.status = MarketStatus::Resolved;
            market.outcome = outcome;
        }
        emit!(Resolved {
            market: market.key(),
            outcome,
            voided: market.status == MarketStatus::Voided,
            price: msg.price,
            expo: msg.exponent,
            publish_time: msg.publish_time,
            yes_pool: market.yes_pool,
            no_pool: market.no_pool,
            price_account: info.key(),
            receiver,
        });
        Ok(())
    }

    /// Permissionless safety valve: if nobody resolved within the window + grace, refund everyone.
    pub fn void_market(ctx: Context<VoidMarket>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        require!(market.status == MarketStatus::Open, StrikeError::MarketNotOpen);
        let deadline = market
            .expiry_ts
            .checked_add(market.settle_window_secs as i64)
            .and_then(|t| t.checked_add(VOID_GRACE_SECS))
            .ok_or(StrikeError::MathOverflow)?;
        require!(now > deadline, StrikeError::VoidTooEarly);
        market.status = MarketStatus::Voided;
        emit!(Voided {
            market: market.key(),
            reason: VoidReason::Unresolved,
        });
        Ok(())
    }

    pub fn claim(ctx: Context<Claim>) -> Result<()> {
        let market = &ctx.accounts.market;
        let position = &mut ctx.accounts.position;
        require!(!position.claimed, StrikeError::AlreadyClaimed);

        let payout = match market.status {
            MarketStatus::Open => return err!(StrikeError::MarketNotSettled),
            MarketStatus::Voided => position
                .yes_amount
                .checked_add(position.no_amount)
                .ok_or(StrikeError::MathOverflow)?,
            MarketStatus::Resolved => {
                let (stake, winning_pool) = match market.outcome {
                    Outcome::Yes => (position.yes_amount, market.yes_pool),
                    Outcome::No => (position.no_amount, market.no_pool),
                    Outcome::Undecided => return err!(StrikeError::MarketNotSettled),
                };
                let total = market
                    .yes_pool
                    .checked_add(market.no_pool)
                    .ok_or(StrikeError::MathOverflow)?;
                math::parimutuel_payout(stake, total, winning_pool)?
            }
        };
        require!(payout > 0, StrikeError::NothingToClaim);
        position.claimed = true;

        let market_key = market.key();
        let signer_seeds: &[&[&[u8]]] = &[&[VAULT_SEED, market_key.as_ref(), &[market.vault_bump]]];
        system_program::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.user.to_account_info(),
                },
                signer_seeds,
            ),
            payout,
        )?;

        emit!(Claimed {
            market: market_key,
            user: ctx.accounts.user.key(),
            amount: payout,
            refund: market.status == MarketStatus::Voided,
        });
        Ok(())
    }

    /// Close a claimed (or zero) position to reclaim its rent. Losing positions in a resolved market
    /// may also be closed since they can never claim.
    pub fn close_position(ctx: Context<ClosePosition>) -> Result<()> {
        let market = &ctx.accounts.market;
        let position = &ctx.accounts.position;
        let closable = match market.status {
            MarketStatus::Open => position.yes_amount == 0 && position.no_amount == 0,
            MarketStatus::Voided => {
                position.claimed || (position.yes_amount == 0 && position.no_amount == 0)
            }
            MarketStatus::Resolved => {
                let stake = match market.outcome {
                    Outcome::Yes => position.yes_amount,
                    Outcome::No => position.no_amount,
                    Outcome::Undecided => 0,
                };
                position.claimed || stake == 0
            }
        };
        require!(closable, StrikeError::PositionNotClosable);
        Ok(())
    }
}

// ---------------------------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------------------------

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetPaused<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ StrikeError::Unauthorized)]
    pub config: Account<'info, Config>,
    pub admin: Signer<'info>,
}

#[derive(Accounts)]
pub struct CreateMarket<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(
        init,
        payer = creator,
        space = 8 + Market::INIT_SPACE,
        seeds = [MARKET_SEED, config.market_count.to_le_bytes().as_ref()],
        bump
    )]
    pub market: Account<'info, Market>,
    /// CHECK: system-owned lamport vault PDA; only this program can sign for it.
    #[account(mut, seeds = [VAULT_SEED, market.key().as_ref()], bump)]
    pub vault: SystemAccount<'info>,
    #[account(
        init,
        payer = creator,
        space = 8 + Position::INIT_SPACE,
        seeds = [POSITION_SEED, market.key().as_ref(), creator.key().as_ref()],
        bump
    )]
    pub creator_position: Account<'info, Position>,
    #[account(mut)]
    pub creator: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Buy<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(mut, seeds = [VAULT_SEED, market.key().as_ref()], bump = market.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(
        init_if_needed,
        payer = user,
        space = 8 + Position::INIT_SPACE,
        seeds = [POSITION_SEED, market.key().as_ref(), user.key().as_ref()],
        bump
    )]
    pub position: Account<'info, Position>,
    #[account(mut)]
    pub user: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Resolve<'info> {
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
    /// CHECK: Pyth `PriceUpdateV2`. Validated in the handler: owner must be in
    /// `ALLOWED_PYTH_RECEIVERS`, then `PriceUpdateV2::try_deserialize` (discriminator + layout),
    /// Full verification, feed id and publish_time window.
    pub price_update: UncheckedAccount<'info>,
    pub resolver: Signer<'info>,
}

#[derive(Accounts)]
pub struct VoidMarket<'info> {
    #[account(mut, seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
    pub caller: Signer<'info>,
}

#[derive(Accounts)]
pub struct Claim<'info> {
    #[account(seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(mut, seeds = [VAULT_SEED, market.key().as_ref()], bump = market.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(
        mut,
        seeds = [POSITION_SEED, market.key().as_ref(), user.key().as_ref()],
        bump = position.bump,
        has_one = market,
        constraint = position.owner == user.key() @ StrikeError::Unauthorized
    )]
    pub position: Account<'info, Position>,
    #[account(mut)]
    pub user: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClosePosition<'info> {
    #[account(seeds = [MARKET_SEED, market.id.to_le_bytes().as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(
        mut,
        close = user,
        seeds = [POSITION_SEED, market.key().as_ref(), user.key().as_ref()],
        bump = position.bump,
        has_one = market,
        constraint = position.owner == user.key() @ StrikeError::Unauthorized
    )]
    pub position: Account<'info, Position>,
    #[account(mut)]
    pub user: Signer<'info>,
}

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub market_count: u64,
    pub paused: bool,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Market {
    pub id: u64,
    pub creator: Pubkey,
    pub feed_id: [u8; 32],
    #[max_len(16)]
    pub symbol: String,
    pub strike_price: i64,
    pub strike_expo: i32,
    pub close_ts: i64,
    pub expiry_ts: i64,
    pub settle_window_secs: u32,
    pub yes_pool: u64,
    pub no_pool: u64,
    pub status: MarketStatus,
    pub outcome: Outcome,
    pub settled_price: i64,
    pub settled_expo: i32,
    pub settled_publish_time: i64,
    /// Receiver program that owned the price account used to resolve (default when unresolved).
    pub settled_receiver: Pubkey,
    pub created_ts: i64,
    pub bump: u8,
    pub vault_bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Position {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub yes_amount: u64,
    pub no_amount: u64,
    pub claimed: bool,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum MarketStatus {
    Open,
    Resolved,
    Voided,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum Outcome {
    Undecided,
    Yes,
    No,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum Side {
    Yes,
    No,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum VoidReason {
    NoWinners,
    Unresolved,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct CreateMarketParams {
    pub feed_id: [u8; 32],
    pub symbol: String,
    pub strike_price: i64,
    pub strike_expo: i32,
    pub close_ts: i64,
    pub expiry_ts: i64,
    pub settle_window_secs: u32,
    pub seed_yes: u64,
    pub seed_no: u64,
}

// ---------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------

#[event]
pub struct MarketCreated {
    pub market: Pubkey,
    pub market_id: u64,
    pub creator: Pubkey,
    pub feed_id: [u8; 32],
    pub symbol: String,
    pub strike_price: i64,
    pub strike_expo: i32,
    pub close_ts: i64,
    pub expiry_ts: i64,
    pub settle_window_secs: u32,
    pub seed_yes: u64,
    pub seed_no: u64,
}

#[event]
pub struct Bought {
    pub market: Pubkey,
    pub user: Pubkey,
    pub side: Side,
    pub amount: u64,
    pub yes_pool: u64,
    pub no_pool: u64,
}

#[event]
pub struct Resolved {
    pub market: Pubkey,
    pub outcome: Outcome,
    pub voided: bool,
    pub price: i64,
    pub expo: i32,
    pub publish_time: i64,
    pub yes_pool: u64,
    pub no_pool: u64,
    /// The PriceUpdateV2 account used.
    pub price_account: Pubkey,
    /// Its owner (one of `ALLOWED_PYTH_RECEIVERS`).
    pub receiver: Pubkey,
}

#[event]
pub struct Claimed {
    pub market: Pubkey,
    pub user: Pubkey,
    pub amount: u64,
    pub refund: bool,
}

#[event]
pub struct Voided {
    pub market: Pubkey,
    pub reason: VoidReason,
}

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

#[error_code]
pub enum StrikeError {
    #[msg("Program is paused")]
    Paused,
    #[msg("Unauthorized")]
    Unauthorized,
    #[msg("close_ts must be in the future")]
    InvalidCloseTime,
    #[msg("expiry_ts must be >= close_ts")]
    InvalidExpiryTime,
    #[msg("expiry_ts is too far in the future")]
    ExpiryTooFar,
    #[msg("settle_window_secs out of range [30, 3600]")]
    InvalidSettleWindow,
    #[msg("Symbol must be 1..=16 bytes")]
    InvalidSymbol,
    #[msg("Invalid strike price or exponent")]
    InvalidStrike,
    #[msg("Amount below minimum (0.001 SOL)")]
    AmountTooSmall,
    #[msg("Market is not open")]
    MarketNotOpen,
    #[msg("Trading is closed for this market")]
    TradingClosed,
    #[msg("Market has not reached expiry yet")]
    NotExpired,
    #[msg("Pyth price update is not fully verified")]
    PriceNotFullyVerified,
    #[msg("Pyth feed id does not match market")]
    FeedIdMismatch,
    #[msg("Pyth publish_time outside settlement window")]
    PublishTimeOutsideWindow,
    #[msg("Too early to void market")]
    VoidTooEarly,
    #[msg("Market not settled")]
    MarketNotSettled,
    #[msg("Position already claimed")]
    AlreadyClaimed,
    #[msg("Nothing to claim")]
    NothingToClaim,
    #[msg("Position cannot be closed yet")]
    PositionNotClosable,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Price account is not owned by an official Pyth receiver program")]
    PriceAccountNotOwnedByReceiver,
    #[msg("Pyth price must be positive")]
    InvalidPrice,
    #[msg("Pyth confidence interval too wide relative to price")]
    PriceConfidenceTooWide,
}
