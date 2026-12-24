# Keep workflow admission arguments tier-specific

T0/T1 admit schemas exposed an untyped `lanes` field and the description said supplied T1 lanes would be ignored. This conflicted with the actual T2-only lane rule, encouraged models to send malformed lane payloads, and led to repeated admission failures. T0/T1 now expose only `tier` and `taskShape`; unknown stale `lanes` fields are stripped at the tool boundary, and the system admission context states the same tier-specific contract. T2 keeps its required explicit lane schema.
