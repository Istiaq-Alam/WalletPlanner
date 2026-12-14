# Cloudflare rate limit rule for /api/auth/*

The application now counts failed sign-ins per address (`login_attempts` table).
This document holds the edge rule that blocks a flood before it reaches the Worker.
The tester did **not** apply this rule. The owner must apply it in the Cloudflare dashboard,
because it changes the live site.

## Rule to create

1. Open the Cloudflare dashboard, then **Performance → Rules → Rate limiting rules** (or
   **Security → WAF → Rate limiting rules**).
2. Select **Create rule**.
3. Enter these values:

| Field | Value |
| --- | --- |
| Rule name | `auth brute force` |
| If incoming requests match | Custom filter expression |
| Expression (Function) | `starts_with(http.request.uri.path, "/api/auth/") and http.request.method eq "POST"` |
| Rate (requests) | `10` |
| Period | `1 minute` |
| Counting (characteristics) | IP address + `http.request.body` is not available, so use **IP address** |
| Then take action | `Block` |
| Duration | `10 minutes` |

4. Save the rule, then keep the **Block** action.
5. Test it: send 12 sign-in requests with a wrong password in one minute from one address.
   The 11th request must answer `429` from Cloudflare, before the Worker runs.

## Notes

- The Worker counter still runs. The two layers do not fight each other: the edge rule stops a
  flood, and the Worker counter locks one address after five failures in fifteen minutes.
- The Worker answers `429` with `retry_after` in the body. The edge rule answers its own block
  page. Tell support staff the difference.
- If the owner uses a shared office address, set **Rate** to `30` per minute. A whole office
  can then sign in, and one attacker still cannot loop fast.
- Free plans include one rate limiting rule. Paid plans allow more.

## Check after the repair

```bash
for i in $(seq 1 12); do
  curl -s -o /dev/null -w "%{http_code} " -X POST https://<site>/api/auth/login \
    -H 'content-type: application/json' \
    -d '{"email":"nobody@example.com","password":"wrong"}'
done; echo
```

Expected: `401` answers, then `429` answers. The `429` must start at or before request 11.
