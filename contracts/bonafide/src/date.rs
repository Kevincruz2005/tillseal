//! Austrian calendar days: written as yyyymmdd, counted as days since 1 January 1970.

/// Days from 1 January 1970 to this date.
fn days(y: i64, m: i64, d: i64) -> i64 {
    let y = if m > 2 { y } else { y - 1 };
    let of_year = (153 * ((m + 9) % 12) + 2) / 5 + d - 1; // years here start in March
    365 * y + y / 4 - y / 100 + y / 400 + of_year - 719_468
}

/// The yyyymmdd of this day.
pub fn date(day: i64) -> u32 {
    let z = day + 719_468;
    let (era, of_era) = (z / 146_097, z % 146_097);
    let year = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year + year / 4 - year / 100);
    let month = (5 * of_year + 2) / 153; // 0 is March
    let d = of_year - (153 * month + 2) / 5 + 1;
    let m = if month < 10 { month + 3 } else { month - 9 };
    let y = year + era * 400 + (m <= 2) as i64;
    (y * 10_000 + m * 100 + d) as u32
}

/// The day number of a yyyymmdd, if the calendar has that day.
pub fn day(yyyymmdd: u32) -> Option<i64> {
    let (y, m, d) = ((yyyymmdd / 10_000) as i64, (yyyymmdd / 100 % 100) as i64, (yyyymmdd % 100) as i64);
    if !(1970..=9999).contains(&y) || !(1..=12).contains(&m) {
        return None;
    }
    let n = days(y, m, d);
    (date(n) == yyyymmdd).then_some(n)
}

/// The ledger time of 00:00 in Vienna at the start of this day. Vienna is one hour ahead of UTC, two in summer. The
/// clocks move at 2 or 3 a.m. on the last Sunday of March and of October, so that Sunday still starts on the old time.
pub fn midnight(day: i64) -> u64 {
    let v = date(day) as i64;
    let (y, m, d) = (v / 10_000, v / 100 % 100, v % 100);
    let last_sunday = 31 - (days(y, m, 31) + 4) % 7; // only asked of March and October
    let summer = (4..=9).contains(&m) || (m == 3 && d > last_sunday) || (m == 10 && d <= last_sunday);
    (day * 86_400 - 3600 * (1 + summer as i64)).max(0) as u64
}

/// The day it is in Vienna.
pub fn today(now: u64) -> i64 {
    let day = ((now + 7200) / 86_400) as i64;
    day - (now < midnight(day)) as i64
}
