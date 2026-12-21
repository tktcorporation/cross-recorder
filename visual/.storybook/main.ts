import type { StorybookConfig } from "@storybook/react-vite";
import { mergeConfig } from "vite";
import { rendererConfig } from "../renderer-config.ts";

const config: StorybookConfig = {
  framework: "@storybook/react-vite",
  core: { builder: { name: "@storybook/builder-vite", options: { viteConfigPath: null } } },
  stories: ["../stories/**/*.stories.tsx"],
  addons: ["@storybook/addon-docs", "@storybook/addon-vitest", "@storybook/addon-a11y"],
  typescript: { reactDocgen: "react-docgen-typescript" },
  async viteFinal(config) {
    return mergeConfig(config, rendererConfig);
  },
};

export default config;
