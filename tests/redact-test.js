// Unit tests for handoff.js redaction. Run: node tests/redact-test.js
"use strict";
const path = require("path");
const { redact } = require(path.join(__dirname, "..", "src", "handoff.js"));

// [input, secret substring that must disappear]
const MUST_REDACT = [
  ["password: hunter", "hunter"], // letters only
  ["password=482193", "482193"], // digits only
  ['"password": "sunshine"', "sunshine"],
  ["DB_PASSWORD=correcthorse", "correcthorse"],
  ["db_pass=letmein", "letmein"],
  ["PASS_WORD: abcdef", "abcdef"],
  ["pwd = 'qwerty'", "qwerty"],
  ["PIN: 4821", "4821"],
  ["passphrase: battery staple", "battery staple"],
  ["SMTP_SECRET=abcdefghij", "abcdefghij"],
  ["mysql -u root -phunter2 mydb", "hunter2"],
  ["app --password swordfish --verbose", "swordfish"],
  ["login --password=123456", "123456"],
  ["New-User -Name x -Password 'opensesame'", "opensesame"],
  ["admin_password := tiger", "tiger"],
  // existing patterns still work
  ["key " + "sk-ant-" + "api03-abcdefghijklmnopqrstuv", "abcdefghijklmnopqrstuv"], // split so secret scanners don't flag the fixture
  ["API_KEY=abc123def456ghi789", "abc123def456ghi789"],
  ["postgres://user:s3cretpw@db:5432/x", "s3cretpw"],
  ["Authorization: Bearer abcdefghijklmnop1234", "abcdefghijklmnop1234"],
  ["ghp_" + "a".repeat(36), "a".repeat(36)],
];

// Must stay exactly as written.
const MUST_KEEP = [
  "password = getPassword()",
  "const secret = config.secret;",
  "password: string;",
  "password: null",
  "password_policy: strict",
  "pin_length: 6",
  "Pass: 102, Fail: 0",
  "spinner: dots",
  "bypass: enabled",
  "compass=north",
  "password: ${DB_PASSWORD}",
  "password=$PGPASS",
  "PASSWORD=<your password>",
  "password: [REDACTED]",
  "secret_name: prod-db",
  "input_tokens: 123456",
  "The password field is required.",
  "password = os.environ.get('PW')",
  "SHA-256 pin: unchanged after write",
  "secret_named_skipped=12",
  "secret_files: 3",
];

let fail = 0;
for (const [input, secret] of MUST_REDACT) {
  const out = redact(input);
  if (out.includes(secret) || !out.includes("[REDACTED")) {
    console.log(`FAIL redact  ${JSON.stringify(input)} -> ${JSON.stringify(out)}`);
    fail++;
  }
}
for (const input of MUST_KEEP) {
  const out = redact(input);
  if (out !== input) {
    console.log(`FAIL keep    ${JSON.stringify(input)} -> ${JSON.stringify(out)}`);
    fail++;
  }
}
console.log(fail ? `${fail} redaction test(s) failed` : `redaction: all ${MUST_REDACT.length + MUST_KEEP.length} cases passed`);
process.exit(fail ? 1 : 0);
