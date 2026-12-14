import type { zhTW } from './zh-TW';

export type CopyKey = keyof typeof zhTW;
export type CopyDict = { readonly [K in CopyKey]: string };
