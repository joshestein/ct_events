import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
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
});
