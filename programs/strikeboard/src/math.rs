//! Pure math helpers (unit-tested with `cargo test`).

use crate::StrikeError;
use anchor_lang::prelude::*;

/// Parimutuel payout: `stake * total_pool / winning_pool`, u128 intermediate, floored.
/// Rounding dust stays in the vault.
pub fn parimutuel_payout(stake: u64, total_pool: u64, winning_pool: u64) -> Result<u64> {
    if stake == 0 || winning_pool == 0 {
        return Ok(0);
    }
    let v = (stake as u128)
        .checked_mul(total_pool as u128)
        .ok_or(StrikeError::MathOverflow)?
        / (winning_pool as u128);
    u64::try_from(v).map_err(|_| error!(StrikeError::MathOverflow))
}

/// Returns true iff `price * 10^price_expo > strike * 10^strike_expo` (strictly; tie => false => NO).
/// Both sides are scaled to the smaller exponent in i128.
pub fn price_strictly_above(price: i64, price_expo: i32, strike: i64, strike_expo: i32) -> Result<bool> {
    let min_expo = price_expo.min(strike_expo);
    let p = scale(price, (price_expo - min_expo) as u32)?;
    let s = scale(strike, (strike_expo - min_expo) as u32)?;
    Ok(p > s)
}

/// Confidence check: `conf <= |price| * max_bps / 10_000` (u128, no overflow). Requires price > 0
/// (a crypto USD price can never legitimately be <= 0).
pub fn conf_within_bps(price: i64, conf: u64, max_bps: u64) -> bool {
    if price <= 0 {
        return false;
    }
    (conf as u128) * 10_000u128 <= (price as u128) * (max_bps as u128)
}

fn scale(v: i64, pow: u32) -> Result<i128> {
    require!(pow <= 36, StrikeError::MathOverflow);
    10i128
        .checked_pow(pow)
        .and_then(|m| (v as i128).checked_mul(m))
        .ok_or(error!(StrikeError::MathOverflow))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conf_check() {
        assert!(conf_within_bps(100_00000000, 1_00000000, 100)); // exactly 1%
        assert!(!conf_within_bps(100_00000000, 1_00000001, 100));
        assert!(!conf_within_bps(0, 0, 100));
        assert!(!conf_within_bps(-5, 0, 100));
        // extreme values must not overflow (u128 math)
        assert!(!conf_within_bps(i64::MAX, u64::MAX, 100));
        assert!(conf_within_bps(i64::MAX, 0, 0));
    }

    #[test]
    fn payout_basic() {
        // pools: yes 3, no 1 (SOL). YES wins: staker with 1 of 3 gets 4/3.
        assert_eq!(parimutuel_payout(1_000, 4_000, 3_000).unwrap(), 1_333);
        assert_eq!(parimutuel_payout(2_000, 4_000, 3_000).unwrap(), 2_666);
        assert_eq!(parimutuel_payout(0, 4_000, 3_000).unwrap(), 0);
        assert_eq!(parimutuel_payout(5, 10, 0).unwrap(), 0);
    }

    #[test]
    fn payout_never_exceeds_total() {
        let stakes = [1u64, 7, 13, 999_999_937];
        let win: u64 = stakes.iter().sum();
        let total = win + 123_456_789;
        let paid: u64 = stakes.iter().map(|s| parimutuel_payout(*s, total, win).unwrap()).sum();
        assert!(paid <= total);
        assert!(total - paid < stakes.len() as u64);
    }

    #[test]
    fn payout_large_values() {
        let big = u64::MAX / 2;
        assert_eq!(parimutuel_payout(big, big, big).unwrap(), big);
    }

    #[test]
    fn compare_same_expo() {
        assert!(price_strictly_above(101, -2, 100, -2).unwrap());
        assert!(!price_strictly_above(100, -2, 100, -2).unwrap()); // tie => NO
        assert!(!price_strictly_above(99, -2, 100, -2).unwrap());
    }

    #[test]
    fn compare_mixed_expo() {
        // price 150.12345678 (expo -8) vs strike 150 (expo 0)
        assert!(price_strictly_above(15_012_345_678, -8, 150, 0).unwrap());
        assert!(!price_strictly_above(15_000_000_000, -8, 150, 0).unwrap());
        // strike 150.5 (1505, -1) vs price 150.49999999
        assert!(!price_strictly_above(15_049_999_999, -8, 1505, -1).unwrap());
        assert!(price_strictly_above(15_050_000_001, -8, 1505, -1).unwrap());
        // negative price
        assert!(!price_strictly_above(-1, -8, 1, -8).unwrap());
    }
}
