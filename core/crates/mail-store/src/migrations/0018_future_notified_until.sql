UPDATE account SET notified_until = min(notified_until, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
