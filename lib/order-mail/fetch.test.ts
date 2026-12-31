import assert from "node:assert/strict"
import { test } from "node:test"

import { parseOrderMailResponse } from "./fetch"

const row = { id: "main~18c0", threadId: "t", from: "order@rakuten.co.jp", subject: "注文内容ご確認", receivedAt: 1, text: "本文", html: null }

test("応答のメールを読み、崩れた行があれば一部だけ読めたものとして扱う", () => {
    assert.deepEqual(parseOrderMailResponse({ ok: true, partial: false, messages: [row] }), {
        messages: [{ id: "main~18c0", threadId: "t", from: "order@rakuten.co.jp", subject: "注文内容ご確認", receivedAt: 1, text: "本文" }],
        partial: false,
    })
    assert.equal(parseOrderMailResponse({ ok: true, partial: true, messages: [] }).partial, true)
    assert.deepEqual(parseOrderMailResponse({ ok: true, messages: [{ ...row, id: 1 }] }), { messages: [], partial: true })
    for (const broken of [null, {}, { ok: false, messages: [] }, { ok: true }]) assert.throws(() => parseOrderMailResponse(broken))
})
