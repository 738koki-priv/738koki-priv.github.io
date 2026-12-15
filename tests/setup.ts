/** Node にはない DOM とストレージを補う。ブラウザの実物では E2E テストで確認する。 */
import "fake-indexeddb/auto";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";

Object.assign(globalThis, { DOMParser, XMLSerializer });
