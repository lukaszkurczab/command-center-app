import { tr } from "@command-center/contracts";
import type { MailMessage } from "@command-center/contracts";

/** What the reply box starts with: the sender's address, "Re:" once, and the letter quoted under an empty line for the answer. */
export function replyDraft(message: MailMessage, when: string): { to: string; subject: string; text: string } {
  const subject = /^\s*re:/i.test(message.subject) ? message.subject : `Re: ${message.subject}`;
  // The start of a long letter is enough to answer it, and the whole must fit the limit of one message.
  const quoted = message.text.slice(0, 20_000).split("\n").map((line) => (line.startsWith(">") ? `>${line}` : `> ${line}`)).join("\n");
  return { to: message.replyTo, subject: subject.slice(0, 500), text: tr(`\n\n${when}, ${message.from} napisał(a):\n${quoted}`, `\n\nOn ${when}, ${message.from} wrote:\n${quoted}`) };
}

/** Addresses as the owner types them: apart by commas, semicolons or spaces. */
export const addressesOf = (text: string): string[] => text.split(/[\s,;]+/).filter((address) => address !== "");
