import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { parseClock, parseLocalDate } from "../src/time.ts";
import { decodeEntities, htmlToText, prefix, truncate } from "../src/text.ts";

describe("text", () => {
  it("leaves an out-of-range numeric entity as it is", () => {
    assert.equal(decodeEntities("a &#99999999; b &#x1F600;"), "a &#99999999; b 😀");
  });

  it("drops half a tag that a Source cut off", () => {
    assert.equal(htmlToText('<p>Live jazz</p><strong style="col'), "Live jazz");
  });

  it("never splits an emoji", () => {
    assert.equal(prefix("ab😀c", 3), "ab😀");
    const cut = truncate(`${"x".repeat(8)}😀😀 more words here`, 10);
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut), `lone surrogate in ${JSON.stringify(cut)}`);
  });

  it("reads long and short month names", () => {
    assert.equal(parseLocalDate("4 December 2026"), "2026-12-04");
    assert.equal(parseLocalDate("07 Nov 2026"), "2026-11-07");
    assert.throws(() => parseLocalDate("TBC"));
  });

  it("reads 12-hour clock times", () => {
    assert.equal(parseClock("8 pm"), "20:00");
    assert.equal(parseClock("10:30 am"), "10:30");
    assert.equal(parseClock("12 pm"), "12:00");
    assert.equal(parseClock("12 am"), "00:00");
    assert.equal(parseClock("noon"), null);
  });
});
