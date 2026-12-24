import { expect, it } from "vitest";
import { shownTitle, showTitle } from "./pageTitle";

it("shows a screen’s own title only while that screen is open", () => {
  expect(shownTitle()).toBeNull();
  const close = showTitle("Post");
  expect(shownTitle()).toBe("Post");
  close();
  expect(shownTitle()).toBeNull();
});

it("leaves the title of the screen that opened when the one before it closes late or twice", () => {
  const closeFirst = showTitle("First");
  const closeSecond = showTitle("Second");
  closeFirst();
  closeFirst();
  expect(shownTitle()).toBe("Second");
  closeSecond();
  expect(shownTitle()).toBeNull();
});
