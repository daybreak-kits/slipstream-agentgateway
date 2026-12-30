import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { currentStepKey, type OnboardingStep } from "@/lib/onboarding";

import { ConnectionInfoNotices, DefaultPasswordNotice, OnboardingStepList } from "./quick-start";

const step = (key: OnboardingStep["key"], done: boolean): OnboardingStep => ({
  key,
  title: key,
  description: "",
  criteria: "",
  done,
});

/** 渲染页面真正用的清单组件，主色只给「当前该做的那一步」（规范 7.2）。 */
function renderSteps(steps: OnboardingStep[]): string {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      null,
      createElement(OnboardingStepList, { steps, onTopup: () => {}, onIssue: () => {} }),
    ),
  );
}

const isPrimary = (html: string) => (html.match(/text-primary-on/g) ?? []).length;

describe("快速上手页只留一个主按钮（票 96，规范 7.2）", () => {
  it("第一个未完成步骤是主色，其余次要；全完成时没有主色", () => {
    const steps = [step("upstream", true), step("topup", false), step("key", false), step("request", false)];
    const html = renderSteps(steps);
    expect(isPrimary(html)).toBe(1);
    expect(html).toMatch(/<button[^>]*text-primary-on[^>]*>((?!<\/button>).)*充值/);
  });

  it("全部完成时一个主色按钮都没有", () => {
    const html = renderSteps(["upstream", "topup", "key", "request"].map((key) => step(key as OnboardingStep["key"], true)));
    expect(isPrimary(html)).toBe(0);
  });

  it("currentStepKey 跳过已完成的步骤，全完成返回 null", () => {
    expect(currentStepKey([step("upstream", true), step("topup", false), step("key", false)])).toBe("topup");
    expect(currentStepKey([step("upstream", true), step("topup", true)])).toBeNull();
    expect(currentStepKey([])).toBeNull();
  });
});
describe("快速上手页的默认口令提醒不写明文值（票 150）", () => {
  it("只说「仍在使用默认口令」，把口令值留在库里", () => {
    const html = renderToStaticMarkup(
      createElement(MemoryRouter, null, createElement(DefaultPasswordNotice)),
    );
    expect(html).toContain("仍在使用默认口令");
    expect(html).toContain("/settings/profile");
    // 出厂默认值 "admin" 不该出现在这条提醒里。
    expect(html).not.toMatch(/admin/i);
  });
});
describe("首页连接信息错误与旧值过期提示可同时出现（RED-03 / FB-13）", () => {
  it("连接首错无数据、但 settings 刷新失败仍保留旧公网地址：错误与可能过期提示同时在", () => {
    const html = renderToStaticMarkup(
      createElement(ConnectionInfoNotices, {
        connectionState: "error",
        settingsReadable: true,
        settingsError: true,
        settingsHasData: true,
        retrying: false,
        onRetry: () => {},
      }),
    );
    expect(html).toContain('data-slot="connection-error"');
    expect(html).toContain('data-slot="connection-stale"');
    expect(html).toContain("可能已过期");
    expect(html).not.toContain("这不代表未配置");
  });
  it("反方向：settings 首错无数据、connection 有旧值也同时标旧；无旧值不误报过期", () => {
    const mixed = renderToStaticMarkup(
      createElement(ConnectionInfoNotices, {
        connectionState: "stale",
        settingsReadable: true,
        settingsError: true,
        settingsHasData: false,
        retrying: false,
        onRetry: () => {},
      }),
    );
    expect(mixed).toContain('data-slot="connection-error"');
    expect(mixed).toContain('data-slot="connection-stale"');
    const onlyError = renderToStaticMarkup(
      createElement(ConnectionInfoNotices, {
        connectionState: "error",
        settingsReadable: true,
        settingsError: true,
        settingsHasData: false,
        retrying: false,
        onRetry: () => {},
      }),
    );
    expect(onlyError).toContain('data-slot="connection-error"');
    expect(onlyError).not.toContain('data-slot="connection-stale"');
  });
});
