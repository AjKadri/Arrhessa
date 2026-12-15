import { indexedDbStore } from "@arrhessa/sdk";

/** What this browser's agents have signed. One instance, so calls queue behind each other. */
export const store = indexedDbStore();
