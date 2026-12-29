import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CalendarBoard } from "./CalendarBoard";

describe("CalendarBoard", () => {
  it.each([{ onDashboard: false }, { onDashboard: true }])("opens in Month, 14 days one tap away (%o)", (props) => {
    const html = renderToStaticMarkup(createElement(CalendarBoard, props));
    expect(html).toMatch(/aria-pressed="true"[^>]*>Month</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>14 days</);
  });
});
