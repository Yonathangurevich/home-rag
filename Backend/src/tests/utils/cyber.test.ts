import { test } from "node:test";
import assert from "node:assert/strict";
import { cyber } from "../../utils/cyber";

test("getKey reads a Bearer header", () => {
    assert.equal(cyber.getKey("Bearer abc", undefined), "abc");
});

test("getKey reads X-API-KEY when there is no Bearer header", () => {
    assert.equal(cyber.getKey(undefined, "abc"), "abc");
    assert.equal(cyber.getKey("Basic xyz", "abc"), "abc");
});

test("getKey returns undefined without a key", () => {
    assert.equal(cyber.getKey(undefined, undefined), undefined);
    assert.equal(cyber.getKey("Basic xyz", undefined), undefined);
});

test("isValidKey accepts the same key and rejects others", () => {
    assert.equal(cyber.isValidKey("abc", "abc"), true);
    assert.equal(cyber.isValidKey("abd", "abc"), false, "same length, different key");
    assert.equal(cyber.isValidKey("abcd", "abc"), false, "different length");
    assert.equal(cyber.isValidKey(undefined, "abc"), false);
});

test("isValidKey rejects everything when the expected key is empty", () => {
    assert.equal(cyber.isValidKey("", ""), false);
    assert.equal(cyber.isValidKey(undefined, ""), false);
});
