import { expect, test } from "bun:test";
import { pluginDetailRequestUrl } from "./pluginDetailRequest.js";

test("plugin detail uses the selected catalog channel and safely encodes its id", () => {
  expect(pluginDetailRequestUrl("official-plugin", "official"))
    .toBe("/api/marketplace/detail?type=plugin&id=official-plugin");
  expect(pluginDetailRequestUrl("community/plugin", "community"))
    .toBe("/api/marketplace/detail?type=plugin&id=community%2Fplugin&channel=community");
});
