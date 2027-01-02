import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useState } from "react";
import { expect } from "storybook/test";
import { Badge } from "../../src/mainview/components/ui/badge";
import { Button } from "../../src/mainview/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../src/mainview/components/ui/card";
import { Switch } from "../../src/mainview/components/ui/switch";

/** Read the semantic tokens from the loaded tokens.css so this page never keeps its own list. */
function readColorTokens() {
  const names = new Set<string>();
  const visit = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule && rule.style.getPropertyValue("--primitive-white")) {
        for (const name of rule.style) {
          if (name.startsWith("--") && !name.startsWith("--primitive-")) names.add(name);
        }
      } else if (rule instanceof CSSGroupingRule) visit(rule.cssRules);
    }
  };
  for (const sheet of document.styleSheets) visit(sheet.cssRules);
  const root = getComputedStyle(document.documentElement);
  return [...names].filter((name) => name !== "--radius" && !name.startsWith("--material-")).map((name) => {
    const value = root.getPropertyValue(name).trim();
    return { name: name.slice(2), color: /^[\d.]+ [\d.]+% [\d.]+%( \/ [\d.]+)?$/.test(value) ? `hsl(${value})` : value };
  });
}

function Colors() {
  const [tokens, setTokens] = useState<{ name: string; color: string }[]>([]);
  useEffect(() => setTokens(readColorTokens()), []);
  return (
    <ul aria-label="Color tokens" style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 12, padding: 24, margin: 0, listStyle: "none" }}>
      {tokens.map(({ name, color }) => (
        <li key={name} style={{ fontSize: 11 }}>
          <div data-color={color} style={{ height: 52, borderRadius: 8, background: color, border: "1px solid hsl(var(--foreground) / 0.16)" }} />
          <p style={{ margin: "6px 0 0" }}>{name}</p>
        </li>
      ))}
    </ul>
  );
}

const row = { display: "flex", alignItems: "center", gap: 12 } as const;

const materials = [
  ["panel", { background: "var(--material-panel-fill)", border: "1px solid var(--material-panel-border)", boxShadow: "var(--material-panel-shadow)" }],
  ["selected", { background: "hsl(var(--foreground) / 0.075)", boxShadow: "var(--material-selected-rim)" }],
  ["silver-fill", { background: "var(--material-silver-fill)", boxShadow: "var(--material-silver-rim)" }],
  ["silver-orb", { background: "var(--material-silver-orb)", boxShadow: "var(--material-silver-rim), var(--material-silver-glow)" }],
] as const;

function Materials() {
  return (
    <ul aria-label="Materials" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 24, minHeight: "100vh", alignContent: "start", padding: 24, margin: 0, listStyle: "none", backgroundImage: "var(--material-backdrop)" }}>
      {materials.map(([name, style]) => (
        <li key={name} style={{ fontSize: 11 }}>
          <div data-material={name} style={{ height: 96, borderRadius: 18, ...style }} />
          <p style={{ margin: "10px 0 0" }}>{name}</p>
        </li>
      ))}
    </ul>
  );
}

function Components() {
  return (
    <div style={{ display: "grid", gap: 24, padding: 24, maxWidth: 560 }}>
      <div style={row}>
        <Button>Default</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="outline">Outline</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="link">Link</Button>
        <Button variant="silver">Silver</Button>
        <Button variant="destructive">Destructive</Button>
      </div>
      <div style={row}>
        <Button size="sm">Small</Button>
        <Button size="lg">Large</Button>
        <Button disabled>Disabled</Button>
      </div>
      <div style={row}>
        <Badge>Default</Badge>
        <Badge variant="secondary">Secondary</Badge>
        <Badge variant="outline">Outline</Badge>
        <Badge variant="destructive">Destructive</Badge>
      </div>
      <div style={row}>
        <Switch aria-label="On" defaultChecked />
        <Switch aria-label="Off" />
        <Switch aria-label="Disabled" disabled />
      </div>
      <Card>
        <CardHeader><CardTitle>Card title</CardTitle></CardHeader>
        <CardContent><p className="text-sm text-muted-foreground">Card content</p></CardContent>
      </Card>
    </div>
  );
}

const meta = {
  title: "Foundations",
  tags: ["visual"],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const ColorTokens: Story = {
  render: () => <Colors />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("recording")).toBeVisible();
    await expect(canvas.getByText("floating-surface")).toBeVisible();
    const colors = canvas.getByRole("list").querySelectorAll("[data-color]");
    for (const swatch of colors) {
      await expect(CSS.supports("color", swatch.getAttribute("data-color") ?? "")).toBe(true);
    }
  },
};

export const MaterialTokens: Story = {
  render: () => <Materials />,
  play: async ({ canvas }) => {
    await expect(canvas.getByText("silver-orb")).toBeVisible();
    // A missing or invalid material token leaves the computed style at "none".
    const painted = [
      ["panel", ["backgroundImage", "boxShadow"]],
      ["selected", ["boxShadow"]],
      ["silver-fill", ["backgroundImage", "boxShadow"]],
      ["silver-orb", ["backgroundImage", "boxShadow"]],
    ] as const;
    const list = canvas.getByRole("list", { name: "Materials" });
    await expect(getComputedStyle(list).backgroundImage).not.toBe("none");
    for (const [name, properties] of painted) {
      const swatch = list.querySelector(`[data-material="${name}"]`)!;
      for (const property of properties) {
        await expect(getComputedStyle(swatch)[property]).not.toBe("none");
      }
    }
  },
};

export const BaseComponents: Story = {
  render: () => <Components />,
  play: async ({ canvas, userEvent }) => {
    const toggle = canvas.getByRole("switch", { name: "Off" });
    await userEvent.click(toggle);
    await expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await expect(toggle).not.toBeChecked();
  },
};
