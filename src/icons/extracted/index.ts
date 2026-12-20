// Complete icon index (merges eager core icons + deferred catalog for IconPicker and tests).
// Runtime components like ProviderIcon / ProviderIconBox import from `./core` to keep boot bundles slim.
import { catalogIcons, catalogIconUrls } from "./catalog";
import {
  adaptSvgToTheme,
  coreIcons,
  coreIconUrls,
  getIconMetadata,
  isDarkInk,
  isTileIcon,
  needsLoadedLightBacking,
  registerIconCatalog,
} from "./core";

registerIconCatalog(catalogIcons, catalogIconUrls);

export const icons: Record<string, string> = {
  ...coreIcons,
  ...catalogIcons,
};

export const iconUrls: Record<string, string> = {
  ...coreIconUrls,
  ...catalogIconUrls,
};

export const iconList = [
  ...Object.keys(icons),
  ...Object.keys(iconUrls),
].sort();

export function getIcon(name: string): string {
  return icons[name.toLowerCase()] || "";
}

export function getIconUrl(name: string): string {
  return iconUrls[name.toLowerCase()] || "";
}

export function hasIcon(name: string): boolean {
  const key = name.toLowerCase();
  return key in icons || key in iconUrls;
}

export function isUrlIcon(name: string): boolean {
  return name.toLowerCase() in iconUrls;
}

export function needsLightBacking(name?: string): boolean {
  return needsLoadedLightBacking(name);
}

export { adaptSvgToTheme, getIconMetadata, isDarkInk, isTileIcon };
