import { describe, expect, it } from "vitest";

import {
  diffCandidateRevisions,
  diffLineGutter,
  diffLineSign,
  diffSideLabel,
  diffSummaryText,
  isDiffable,
} from "./diff";

describe("文字对比的逐行展示（票 61）", () => {
  it("相同行两侧都有行号，单元格是空白", () => {
    expect(diffLineGutter({ left_line: 3, right_line: 5 })).toEqual({
      left: "3",
      right: "5",
    });
    expect(diffLineSign("same")).toBe(" ");
  });

  it("删除行只有左侧行号，标记为减号", () => {
    expect(diffLineGutter({ left_line: 7, right_line: null })).toEqual({
      left: "7",
      right: "",
    });
    expect(diffLineSign("removed")).toBe("-");
  });

  it("新增行只有右侧行号，标记为加号", () => {
    expect(diffLineGutter({ left_line: null, right_line: 8 })).toEqual({
      left: "",
      right: "8",
    });
    expect(diffLineSign("added")).toBe("+");
  });
});

describe("文字对比的摘要计数", () => {
  it("用中文写清相同、新增、删除的行数", () => {
    expect(diffSummaryText({ same: 12, added: 3, removed: 1 })).toBe(
      "相同 12 行，新增 3 行，删除 1 行",
    );
  });

  it("没有差异时也给出三个计数", () => {
    expect(diffSummaryText({ same: 40, added: 0, removed: 0 })).toBe(
      "相同 40 行，新增 0 行，删除 0 行",
    );
  });
});

describe("对比两侧的称呼", () => {
  it("磁盘上正在生效的一侧叫当前运行版本", () => {
    expect(diffSideLabel({ current: true, revision_id: null })).toBe("当前运行版本");
  });

  it("留档的一侧写版本号", () => {
    expect(diffSideLabel({ current: false, revision_id: "rev_03" })).toBe("版本 rev_03");
  });
});

describe("可选的对比对象", () => {
  const rows = [
    { id: "rev_05", has_full_content: true },
    { id: "rev_04", has_full_content: false },
    { id: "rev_03", has_full_content: true },
  ];

  it("只列保留完整内容的记录，并排除正在查看的这一条", () => {
    expect(diffCandidateRevisions(rows, "rev_05").map((row) => row.id)).toEqual(["rev_03"]);
  });

  it("摘要行不能参与对比", () => {
    expect(isDiffable({ has_full_content: false })).toBe(false);
    expect(isDiffable({ has_full_content: true })).toBe(true);
  });
});
