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
  names.delete("--radius");
  return [...names].map((name) => {
    const value = root.getPropertyValue(name).trim();
    return { name: name.slice(2), color: /^[\d.]+ [\d.]+% [\d.]+%$/.test(value) ? `hsl(${value})` : value };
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

function Components() {
  return (
    <div style={{ display: "grid", gap: 24, padding: 24, maxWidth: 560 }}>
      <div style={row}>
        <Button>Default</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="outline">Outline</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="link">Link</Button>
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
