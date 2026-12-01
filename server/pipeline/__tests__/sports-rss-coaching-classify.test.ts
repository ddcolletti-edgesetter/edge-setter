import { describe, expect, it } from "vitest";
import { classifyText } from "../adapters/sports-rss";

// Coaching patterns run on the headline only, and need a hire verb near "head
// coach" or an exit verb near a coaching/GM title. Prod before this: 84 rows /
// 23 distinct coaching_change, all quotes, mailbags and notebooks.
const type = (headline: string, description = "") => classifyText(headline, description, 0)?.eventType ?? null;

describe("sports-rss coaching classification", () => {
  it("a coach quote about an injury is an injury, even when the description names the head coach", () => {
    expect(type(
      "Campbell: Hutchinson out for season with knee injury",
      "Lions head coach Dan Campbell said Aidan Hutchinson will miss the rest of the year.",
    )).toBe("injury_update");
  });

  it("a description mentioning a coach can't make a headline a coaching change", () => {
    expect(type("Lions practice notes", "Head coach Dan Campbell fired up the team; the OC was dismissed from drills early")).not.toBe("coaching_change");
  });

  it("mailbags and coach quotes are not coaching changes", () => {
    expect(type("Mailbag: Head coach search, draft picks and more")).not.toBe("coaching_change");
    expect(type("Mailbag: Is it time for the Eagles to fire head coach Nick Sirianni?")).not.toBe("coaching_change");
    expect(type("Nick Sirianni: We're going to 'continue to fight'", "Eagles head coach Nick Sirianni spoke Monday.")).not.toBe("coaching_change");
  });

  it("real firings and hires are coaching changes", () => {
    expect(type("Bears fire head coach Matt Eberflus")).toBe("coaching_change");
    expect(type("Thomas Brown named interim head coach")).toBe("coaching_change");
    expect(type("Raiders hire Pete Carroll as head coach")).toBe("coaching_change");
    expect(type("Jets part ways with offensive coordinator")).toBe("coaching_change");
    expect(type("Head coach Brian Daboll fired after 2-8 start")).toBe("coaching_change");
  });

  it("'fired up' and other non-exit uses of fire are not coaching changes", () => {
    expect(type("Head coach fired up after big win")).not.toBe("coaching_change");
    expect(type("Campbell fired up about Lions defense")).not.toBe("coaching_change");
    expect(type("Head coach under fire after third straight loss")).not.toBe("coaching_change");
  });

  it("bare 'head coach' or bare 'fired' in a headline no longer match", () => {
    expect(type("Head coach Sean McDermott on Bills' playoff push")).toBeNull();
    expect(type("Stafford fired a dart to St. Brown")).toBeNull();
  });

  it("re-signing ('resign') a player is not a coach resigning", () => {
    expect(type("Chiefs resign punter to one-year deal")).not.toBe("coaching_change");
  });
});
