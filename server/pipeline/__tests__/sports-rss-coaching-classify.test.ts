import { describe, expect, it } from "vitest";
import { classifyText } from "../adapters/sports-rss";

// Coaching patterns run on the headline only, and need a hire verb near "head
// coach" or an exit verb near a coaching/GM title. Prod before this: 84 rows /
// 23 distinct coaching_change, all quotes, mailbags and notebooks.
const type = (headline: string, description = "") => classifyText("NFL", headline, description, 0)?.eventType ?? null;
const cfbType = (headline: string, description = "") => classifyText("CFB", headline, description, 0)?.eventType ?? null;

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

  it("non-exit senses of dismiss/resign are not coaching changes", () => {
    expect(type("Head coach Dan Campbell dismisses talk of rift with Goff")).not.toBe("coaching_change");
    expect(type("Coach Sirianni dismissed criticism of play-calling")).not.toBe("coaching_change");
    expect(type("Lions dismiss talk about head coach future")).not.toBe("coaching_change");
    expect(type("Head coach Mike Tomlin resigns himself to a slow start")).not.toBe("coaching_change");
    expect(type("Jets coach resigned to playing without Rodgers")).not.toBe("coaching_change");
  });

  it("exit senses of dismiss/resign are coaching changes", () => {
    expect(type("Mike Vrabel resigns as head coach")).toBe("coaching_change");
    expect(type("Lions dismiss defensive coordinator Aaron Glenn")).toBe("coaching_change");
    expect(type("Offensive coordinator Joe Brady was dismissed after loss")).toBe("coaching_change");
    expect(type("WR was dismissed after arrest")).not.toBe("coaching_change");
  });

  it("a title-less headline exit counts only when the description corroborates a coach/GM title", () => {
    expect(type("Raiders fire Pete Carroll", "The Raiders fired head coach Pete Carroll on Monday after a 3-12 season.")).toBe("coaching_change");
    expect(type("Raiders fire Pete Carroll", "")).not.toBe("coaching_change");
    // The description alone never triggers: no exit verb aimed at a name in the headline.
    expect(type("Raiders lose to Chiefs", "The team fired head coach Pete Carroll on Monday.")).not.toBe("coaching_change");
  });

  it("the description must tie the headline's name to the title; a coach mentioned elsewhere doesn't count", () => {
    const coachElsewhere = "Head coach Andy Reid said the offense found its rhythm in the second half.";
    expect(type("Mahomes fires Kelce a touchdown pass", coachElsewhere)).not.toBe("coaching_change");
    expect(type("Burrow fires Chase a 40-yard strike", coachElsewhere)).not.toBe("coaching_change");
    expect(type("Rams part ways with Cooper Kupp", coachElsewhere)).not.toBe("coaching_change");
    expect(type("Ravens parted ways with Odell Beckham", coachElsewhere)).not.toBe("coaching_change");
    expect(type("Rams part ways with Cooper Kupp", "The Rams released wide receiver Cooper Kupp on Wednesday.")).not.toBe("coaching_change");
    // The name appears, and so does a coach, but they aren't tied: title not adjacent, or 3+ words away.
    expect(type("Rams part ways with Cooper Kupp", "Head coach Sean McVay said Cooper Kupp was a tremendous player.")).not.toBe("coaching_change");
    expect(type("Burrow fires Chase a 40-yard strike", "Bengals coach Zac Taylor praised Chase after the game.")).not.toBe("coaching_change");
    expect(type("Jets part ways with Aaron Rodgers", "Aaron Rodgers, who played for coach Robert Saleh, was released.")).not.toBe("coaching_change");
    expect(type("Raiders fire Pete Carroll", "Las Vegas let go of head coach Pete Carroll.")).toBe("coaching_change");
    expect(type("Raiders fire Pete Carroll", "Pete Carroll, the Raiders' head coach, was let go Monday.")).toBe("coaching_change");
  });

  // Denials and hedges are left to the shared negation filter (a later PR).
  it.todo("\"Bears won't fire head coach Ben Johnson\" is not a coaching change");
  it.todo("\"Jets considering firing head coach\" is not a coaching change");

  it("re-signing ('resign') a player is not a coach resigning", () => {
    expect(type("Chiefs resign punter to one-year deal")).not.toBe("coaching_change");
  });
});

// NFL-only fix; other leagues pending census. CFB keeps the legacy patterns on
// headline + description (firing/hiring season), so these must stay coaching_change.
describe("sports-rss coaching classification, non-NFL (legacy patterns)", () => {
  it("CFB firings and hires stay coaching_change", () => {
    expect(cfbType("Billy Napier out as Florida head coach")).toBe("coaching_change");
    expect(cfbType("Florida moves on from Billy Napier", "Florida parted with head coach Billy Napier on Sunday.")).toBe("coaching_change");
    expect(cfbType("Billy Napier ousted at Florida", "The Gators ousted head coach Billy Napier after a 4-5 start.")).toBe("coaching_change");
    expect(cfbType("Napier relieved of duties at Florida", "Head coach Billy Napier was relieved of his duties.")).toBe("coaching_change");
    expect(cfbType("Florida head coach Billy Napier let go after loss")).toBe("coaching_change");
    expect(cfbType("Texas A&M lands Jeff Brohm as head coach")).toBe("coaching_change");
    expect(cfbType("Auburn hires Jeff Brohm", "Auburn hired Jeff Brohm as its next head coach.")).toBe("coaching_change");
  });
});
