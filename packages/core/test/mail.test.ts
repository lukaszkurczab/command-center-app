import assert from "node:assert/strict";
import test from "node:test";
import { defaultSettings, type Settings } from "@command-center/contracts";
import { AppError } from "../src/errors.ts";
import { htmlToText, type Mailbox, MailService } from "../src/mail.ts";

test("a message written as a web page is reduced to its words, and a link shows where it really leads", () => {
  const html = `<html><head><title>x</title><style>p { color: red }</style></head><body>
    <p>Dzie&#324; dobry,&nbsp;pani&nbsp;Anno &amp; sp&oacute;&#x142;ka</p><script>alert(1)</script><!-- note -->
    <div>Pierwsza<br>druga</div><img src="https://tracker.example/open.gif">
    <a href="https://evil.example/login">https://bank.example</a> <a href='https://a.example'>https://a.example</a></body></html>`;
  assert.equal(htmlToText(html), "Dzień dobry, pani Anno & sp&oacute;łka\n\nPierwsza\ndruga\nhttps://bank.example (https://evil.example/login) https://a.example");
  assert.equal(htmlToText("a < b &lt;script&gt; &#0; &#99999999;"), "a < b <script> &#0; &#99999999;");
});

test("a mailbox is stored only when the server takes the password, and a refused password is read again", async () => {
  let settings: Settings = defaultSettings;
  const box = { address: "kontakt@zielnik.example", imapHost: "imap.example.com", smtpHost: "smtp.example.com" };
  let right = "first";
  const refuseUnless = (password: string) => { if (password !== right) throw new AppError("VALIDATION", "refused", { reason: "mail_auth" }); };
  const closed: string[] = [];
  const mailbox = {
    verify: async (a) => refuseUnless(a.password), folders: async (a) => { refuseUnless(a.password); return []; }, send: async (a) => refuseUnless(a.password),
    close: (address) => void closed.push(address),
  } as Partial<Mailbox> as Mailbox;
  const asked: string[] = [];
  let kept: string | null = "wrong";
  const audit: unknown[] = [];
  const mail = new MailService(
    { get: () => settings, update: (change) => (settings = { ...settings, ...change } as Settings) }, mailbox,
    async (name) => { asked.push(name); return kept; }, (action, details) => audit.push({ action, ...details }),
  );

  await assert.rejects(mail.connect("Zielnik", box), /refused/);
  assert.deepEqual(settings.mailboxes, {});
  kept = "first";
  await mail.connect("Zielnik", box);
  assert.deepEqual(settings.mailboxes, { Zielnik: box });
  await mail.folders("Zielnik");
  assert.deepEqual(asked, ["mail:kontakt@zielnik.example", "mail:kontakt@zielnik.example"], "the second call used the password in memory");

  right = "second"; // changed on the server
  await assert.rejects(mail.folders("Zielnik"), /refused/);
  kept = "second";
  await mail.send("Zielnik", { to: ["a@example.com", "b@example.com"], cc: ["c@example.com"], subject: "Temat", text: "Treść", replyTo: { folder: "INBOX", uid: 7 } });
  assert.equal(asked.length, 3, "after a refusal the Keychain is asked again");
  assert.deepEqual(audit, [{ action: "mail.sent", project: "Zielnik", recipients: 3, reply: true }]);

  await assert.rejects(mail.folders("Inny"), (e: AppError) => e.code === "NOT_FOUND");
  mail.disconnect("Zielnik");
  assert.deepEqual(settings.mailboxes, {});
  assert.equal(closed.at(-1), box.address);
});
