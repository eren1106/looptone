import { expect, test } from "bun:test";
import { addressKind, hasPairing, sameSecret } from "./homeNetwork";

test("only this computer and private ranges get in", () => {
  for (const ip of ["127.0.0.1", "127.8.0.3", "::1", "::ffff:127.0.0.1"])
    expect(addressKind(ip)).toBe("loopback");
  for (const ip of [
    "10.0.0.7",
    "172.16.0.1",
    "172.31.255.254",
    "192.168.1.20",
    "::ffff:192.168.1.20",
    "fd12:3456::1",
    "fc00::1",
    "fe80::1c2:3",
    "FE80::1%eth0",
  ])
    expect(addressKind(ip)).toBe("private");
  for (const ip of [
    "8.8.8.8",
    "172.15.0.1",
    "172.32.0.1",
    "192.169.0.1",
    "169.254.1.1",
    "0.0.0.0",
    "300.168.1.1",
    "2001:db8::1",
    "::",
    "fec0::1",
    "",
    "not an address",
  ])
    expect(addressKind(ip)).toBe("public");
});

test("a device is paired only with the exact token", () => {
  const token = "s3cret-token_value";
  expect(sameSecret(token, token)).toBe(true);
  expect(sameSecret("s3cret-token_valuf", token)).toBe(false);
  expect(sameSecret("", "")).toBe(false);

  expect(hasPairing(`theme=dark; looptone_pair=${token}`, token)).toBe(true);
  expect(hasPairing(`looptone_pair=${token}x`, token)).toBe(false);
  expect(hasPairing(`other=${token}`, token)).toBe(false);
  expect(hasPairing(null, token)).toBe(false);
});
