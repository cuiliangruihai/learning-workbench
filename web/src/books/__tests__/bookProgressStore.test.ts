import { beforeEach, describe, expect, it } from "vitest";
import {
  loadLocalBookProgress,
  mergeBookProgress,
  saveLocalBookProgressMap,
} from "../bookProgressStore";

describe("bookProgressStore", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("migrates legacy recent-books entries and lets newer v1 entries override them", () => {
    localStorage.setItem(
      "myworld:recent-books:v1",
      JSON.stringify([{ path: "math-books/线性代数.pdf", title: "线代", page: 12, openedAt: 100 }]),
    );
    expect(loadLocalBookProgress()["math-books/线性代数.pdf"]).toEqual({
      page: 12,
      offsetRatio: 0,
      updatedAt: 100,
    });

    saveLocalBookProgressMap({
      "math-books/线性代数.pdf": { page: 126, offsetRatio: 0.35, numPages: 240, updatedAt: 500 },
    });
    expect(loadLocalBookProgress()["math-books/线性代数.pdf"]).toEqual({
      page: 126,
      offsetRatio: 0.35,
      numPages: 240,
      updatedAt: 500,
    });
  });

  it("merges local and remote progress keeping the latest timestamp per book", () => {
    const merged = mergeBookProgress(
      {
        "book-a": { page: 50, offsetRatio: 0.2, numPages: 200, updatedAt: 1000 },
        "book-b": { page: 20, offsetRatio: 0, updatedAt: 3000 },
      },
      {
        "book-a": { page: 88, offsetRatio: 0.5, numPages: 200, updatedAt: 2000 },
        "book-b": { page: 5, offsetRatio: 0.1, numPages: 100, updatedAt: 1500 },
        "book-c": { page: 3, offsetRatio: 0.4, numPages: 50, updatedAt: 500 },
      },
    );

    expect(merged["book-a"].page).toBe(88);
    expect(merged["book-b"].page).toBe(20);
    expect(merged["book-c"].page).toBe(3);
  });
});
