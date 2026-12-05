/** Four-letter tickers for the indices, for the character grids. */
const KNOWN: Array<[RegExp, string]> = [
  [/dram/i, "DRAM"],
  [/nand/i, "NAND"],
  [/wafer|n3/i, "N3"],
  [/oled/i, "OLED"],
  [/lithium/i, "LiCO"],
  [/freight/i, "FRGT"],
  [/alumin/i, "ALUM"],
  [/labo/i, "LABR"],
];
export const ticker = (id: string, name = id) => KNOWN.find(([re]) => re.test(id))?.[1] ?? name.replace(/[^A-Za-z]/g, "").slice(0, 4).toUpperCase();
