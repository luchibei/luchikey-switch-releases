import { describe, expect, it } from "vitest";
import {
  greetingNameOf,
  greetingPartOf,
} from "@/components/luchikey/home/greeting";

describe("greetingPartOf", () => {
  it.each([
    { hour: 0, part: "evening" },
    { hour: 4, part: "evening" },
    { hour: 5, part: "morning" },
    { hour: 11, part: "morning" },
    { hour: 12, part: "afternoon" },
    { hour: 17, part: "afternoon" },
    { hour: 18, part: "evening" },
    { hour: 23, part: "evening" },
  ])("puts $hour o'clock in the $part", ({ hour, part }) => {
    expect(greetingPartOf(hour)).toBe(part);
  });
});

describe("greetingNameOf", () => {
  it("uses the username, else the part of the email before the last @", () => {
    expect(
      greetingNameOf({ username: " Lu ", email: "smoke@example.com" }),
    ).toBe("Lu");
    expect(greetingNameOf({ username: "", email: "smoke@example.com" })).toBe(
      "smoke",
    );
    expect(greetingNameOf({ username: "", email: "a@b@example.com" })).toBe(
      "a@b",
    );
  });

  it("is empty when there is nobody to greet", () => {
    expect(greetingNameOf(null)).toBe("");
    expect(greetingNameOf(undefined)).toBe("");
    expect(greetingNameOf({ username: "", email: "" })).toBe("");
  });
});
