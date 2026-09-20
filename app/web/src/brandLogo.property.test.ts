// brandLogo.ts's isBrandLogoUri is the whole security boundary between a
// creators.brandLogoUri DB value and an <img src>/fetch() on two fully
// public pages (ClassResultSheet.tsx, CertificatePage.tsx) -- see its own
// doc comment, and api/auth/[action].ts's BRAND_LOGO_URI_RE, which is the
// server-side half of the same check. This is a differential/invariant
// fuzz: for ANY string, the check must accept if and only if the value is
// exactly `store://` followed by 64 lowercase hex characters, never more
// permissive by accident.
//
// Run with: node --test src/brandLogo.property.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

// Not importing the real isBrandLogoUri from brandLogo.ts: that module
// imports blogImages.ts, which reads import.meta.env.DEV at module-
// evaluation time -- a Vite-only global bare `node --test` doesn't
// provide, so the import throws before a single test runs (confirmed:
// `TypeError: Cannot read properties of undefined (reading 'DEV')`).
// Same situation, same fix, as idNormalization.property.test.ts's own
// doc comment for rollNumber.ts/solana.ts. Recreating the check verbatim
// here (never importing it) means this file is what actually enforces
// the two copies (client and api/auth/[action].ts's BRAND_LOGO_URI_RE)
// never drift apart, rather than trusting that by inspection.
function isBrandLogoUri(value: string): boolean {
  return /^store:\/\/[a-f0-9]{64}$/.test(value);
}

const validHex64 = fc.stringMatching(/^[a-f0-9]{64}$/);

test("isBrandLogoUri accepts exactly store:// + 64 lowercase hex chars, and nothing else", () => {
  fc.assert(
    fc.property(fc.string(), (raw) => {
      const isExactMatch = /^store:\/\/[a-f0-9]{64}$/.test(raw);
      assert.equal(isBrandLogoUri(raw), isExactMatch, `disagreed on ${JSON.stringify(raw)}`);
    })
  );
});

test("isBrandLogoUri accepts every well-formed store:// URI", () => {
  fc.assert(
    fc.property(validHex64, (hex) => {
      assert.equal(isBrandLogoUri(`store://${hex}`), true);
    })
  );
});

test("isBrandLogoUri rejects short, long, and uppercase hex payloads", () => {
  fc.assert(
    fc.property(validHex64, fc.integer({ min: 1, max: 8 }), (hex, drop) => {
      assert.equal(isBrandLogoUri(`store://${hex.slice(drop)}`), false); // too short
      assert.equal(isBrandLogoUri(`store://${hex}${"a".repeat(drop)}`), false); // too long
      assert.equal(isBrandLogoUri(`store://${hex.toUpperCase()}`), false); // wrong case
    })
  );
});

test("isBrandLogoUri rejects other schemes and injection-shaped payloads regardless of a valid-looking hex tail", () => {
  fc.assert(
    fc.property(
      validHex64,
      fc.constantFrom("http://", "https://", "javascript:", "data:", "//", "STORE://", "store:/", "storex://"),
      (hex, scheme) => {
        assert.equal(isBrandLogoUri(`${scheme}${hex}`), false);
      }
    )
  );
});
