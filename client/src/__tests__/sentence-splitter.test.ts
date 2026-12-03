import { describe, expect, it } from "vitest";
import { firstSentence, splitSentences } from "@/lib/sentences";
import { withoutTemplateSentences } from "@/components/board/boardAdapters";
import { withoutEngineRationale } from "@/lib/engineRationale";

/**
 * The NFL card's "Why it matters" printed "T.J." for T.J. Bass: the splitter cut
 * at the period after the initial, the rest was dropped as a template sentence,
 * and the initials were what remained.
 */
describe("splitSentences keeps initials and abbreviations inside a sentence", () => {
  for (const name of ["T.J. Bass", "A.J. Brown", "C.J. Stroud", "D.J. Moore"]) {
    it(`${name} stays one sentence`, () => {
      const text = `${name} was limited in practice Thursday. He is listed as questionable.`;
      expect(splitSentences(text)).toEqual([
        `${name} was limited in practice Thursday.`,
        "He is listed as questionable.",
      ]);
      expect(firstSentence(`${name} is out.`)).toBe(`${name} is out.`);
    });
  }

  it("splits a normal two-sentence blurb", () => {
    expect(splitSentences("The Eagles placed him on injured reserve. He will miss at least four games."))
      .toEqual(["The Eagles placed him on injured reserve.", "He will miss at least four games."]);
  });

  it("also ends on ? and ! and on a quote after the period", () => {
    expect(splitSentences('Is he playing? "We will see." Coach said so!'))
      .toEqual(["Is he playing?", '"We will see."', "Coach said so!"]);
  });

  it("does not split after Jr. / St. / vs., or before a lower-case word", () => {
    expect(splitSentences("Marvin Harrison Jr. is out vs. Dallas at St. Louis. Next week is open."))
      .toEqual(["Marvin Harrison Jr. is out vs. Dallas at St. Louis.", "Next week is open."]);
    expect(splitSentences("Up 3.5 to 7.5 today. done")).toEqual(["Up 3.5 to 7.5 today. done"]);
  });

  it("empty and single-sentence input", () => {
    expect(splitSentences("")).toEqual([]);
    expect(splitSentences(null)).toEqual([]);
    expect(splitSentences("No period here")).toEqual(["No period here"]);
  });
});

describe("the card copy that printed 'T.J.'", () => {
  it("withoutTemplateSentences drops the template sentence whole, not leaving the initials", () => {
    expect(withoutTemplateSentences("T.J. Bass is a confirmed scratch — direct market impact expected.")).toBeUndefined();
    expect(withoutTemplateSentences(
      "A.J. Brown is a confirmed scratch — direct market impact expected. He missed practice all week.",
    )).toBe("He missed practice all week.");
  });

  it("withoutEngineRationale keeps a name's initials with the rest of its sentence", () => {
    expect(withoutEngineRationale("C.J. Stroud returned to practice. Confidence increased by 4 points."))
      .toBe("C.J. Stroud returned to practice.");
  });
});
