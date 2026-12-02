import { describe, expect, it } from "vitest";
import { classifyText } from "../adapters/sports-rss";

// NFL injury recall + precision. Prod, 2026-12-01: the four recall headlines were
// classified NONE; the Mayfield headline was injury_update on its negation.
const type = (headline: string, description = "") => classifyText("NFL", headline, description, 0)?.eventType ?? null;
const cfbType = (headline: string, description = "") => classifyText("CFB", headline, description, 0)?.eventType ?? null;

describe("sports-rss NFL injury recall (prod misses, 2026-12-01)", () => {
  it.each([
    "Sources: Saints QB Shough out indefinitely due to separated shoulder",
    "Tyler Shough: Could be done for season",
    "Kenneth Walker: Ready for Thursday after full practice",
    "Kyren Williams: Remains limited, but on track for Thursday",
  ])("%s → injury_update", (headline) => {
    expect(type(headline)).toBe("injury_update");
  });

  it.each([
    "Saints QB Shough done for the season",
    "Puka Nacua out for the rest of the season",
    "Mahomes limited in Wednesday's practice",
    "Mahomes limited Wednesday with ankle",
    "Josh Allen: Logs limited session",
    "George Kittle: Limited again",
    "Travis Kelce practiced in full Thursday",
    "Nico Collins fully participated Friday",
    "Kenneth Walker: Ready for Sunday",
    "Bijan Robinson: On track for Sunday",
  ])("other availability shapes: %s → injury_update", (headline) => {
    expect(type(headline)).toBe("injury_update");
  });
});

describe("sports-rss NFL injury negations", () => {
  it("Mayfield's struggles 'not injury-related at all' is not an injury (prod false positive)", () => {
    expect(type("Mayfield's struggles 'not injury-related at all'")).not.toBe("injury_update");
  });

  it.each([
    "Bowles: Mayfield's struggles not injury related",
    "No injury for Lamar Jackson after scary hit",
    "Hurts says he's injury-free heading into playoffs",
    "Kelce benching was not due to injury, Reid says",
    "Purdy not injured, 49ers say",
  ])("%s → not injury_update", (headline) => {
    expect(type(headline)).not.toBe("injury_update");
  });

  it("a headline that denies an injury isn't overruled by its description", () => {
    expect(type(
      "Mayfield's struggles 'not injury-related at all'",
      "Bowles said Mayfield, who had a knee injury in October, is healthy.",
    )).not.toBe("injury_update");
  });

  it("a negation elsewhere doesn't hide a real injury in the same headline", () => {
    expect(type("Kittle injured again after injury-free camp")).toBe("injury_update");
  });

  it("a neutral headline still classifies from a real injury in the description", () => {
    expect(type("Dolphins make roster moves", "The Miami Dolphins placed Malik Washington on the injured reserve list.")).toBe("injury_update");
  });
});

describe("sports-rss NFL injury precision: limited / ready / full that aren't injury news", () => {
  it.each([
    "Chiefs release limited edition throwback jersey",
    "Jets QB ready to sign extension",
    "Full 7-round mock draft: Bears land QB at No. 1",
    "Bills ready for Sunday's showdown with Chiefs",
    "Eagles finalize full practice squad",
    "Ravens release full practice schedule for training camp",
    "Rams' run game remains limited without Nacua",
    "Chiefs offense limited again in loss to Bills",
    "Kyren Williams: Limited to 12 snaps in blowout",
    "Lions ready to make a playoff push",
    "Packers: Ready for Sunday night",
    "Kansas City: Ready for Sunday",
    "Jets done for the season after loss to Patriots",
    "Bengals' playoff hopes done for the season",
    "Cowboys: limited seats remain for Thursday game",
    "Watch the full replay of Sunday's win",
    "Steelers full slate of preseason games announced",
    "Is Sam Darnold ready for the playoffs?",
  ])("%s → not injury_update", (headline) => {
    expect(type(headline)).not.toBe("injury_update");
  });
});

describe("sports-rss injury: other leagues unchanged", () => {
  it("new NFL availability patterns don't apply to CFB", () => {
    expect(cfbType("Quinn Ewers: Remains limited")).toBeNull();
    expect(cfbType("Ewers out indefinitely")).toBeNull();
  });

  it("CFB keeps the legacy injury patterns", () => {
    expect(cfbType("Ewers questionable with ankle injury")).toBe("injury_update");
  });
});
