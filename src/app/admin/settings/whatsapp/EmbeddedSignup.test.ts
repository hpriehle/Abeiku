import { readFileSync } from "fs";
import { it, expect, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock("next/script", () => ({ default: () => null }));

it("the new-number choice is on the Connect WhatsApp card, off by default, with no warning until ticked", async () => {
  process.env.NEXT_PUBLIC_WHATSAPP_APP_ID = "1";
  process.env.NEXT_PUBLIC_WHATSAPP_CONFIG_ID = "2";
  const { EmbeddedSignup } = await import("./EmbeddedSignup");
  const html = renderToStaticMarkup(createElement(EmbeddedSignup));
  expect(html).toContain("This is a new number, not used in any WhatsApp app");
  expect(html).not.toContain("checked");
  expect(html).not.toContain("Warning");
});

it("connected: offers a different number, without the new-number choice", async () => {
  process.env.NEXT_PUBLIC_WHATSAPP_APP_ID = "1";
  process.env.NEXT_PUBLIC_WHATSAPP_CONFIG_ID = "2";
  const { EmbeddedSignup } = await import("./EmbeddedSignup");
  const html = renderToStaticMarkup(createElement(EmbeddedSignup, { currentNumber: "+233 59 795 7528" }));
  expect(html).toContain("Connect a different number");
  expect(html).not.toContain("This is a new number");
  expect(html).not.toContain("checkbox");
});

// The SDK throws "Expression is of type asyncfunction" on an async callback, before the popup opens.
it("FB.login gets a non-async callback", () => {
  const source = readFileSync(new URL("./EmbeddedSignup.tsx", import.meta.url), "utf8");
  expect(source).toMatch(/FB\.login\(\s*\(response\) => void/);
});
