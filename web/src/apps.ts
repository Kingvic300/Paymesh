/** Our other apps, which Chat may suggest. Every link is public. Keep each line short: it is paid for with every message. */
const APPS = [
  ["Stake-Sync", "https://usestakesync.xyz", "stay consistent with habits and goals by staking money and proving you followed through"],
  ["Klyro", "https://klyro.usestakesync.xyz", "smart wallet opened with a fingerprint or face, no seed phrase"],
  ["Owndex", "https://owndex.online", "scan a product you buy and own some of the company's stock from $1"],
  ["Forma", "https://github.com/Kingvic300/Forma", "free offline desktop office app for documents, sheets, slides and PDFs"],
  ["Huntly", "https://github.com/Kingvic300/Huntly", "open-source private job-hunting assistant that finds jobs and tailors CVs"],
  ["Deck", "https://github.com/Kingvic300/Deck", "manage a Linux machine from one window"],
  ["Prismagram", "https://github.com/Kingvic300/Prismagram", "draws a Prisma schema as a diagram"],
] as const;

export const appsPrompt = `Paymesh's makers also built: ${APPS.map(([name, url, what]) => `${name} (${url}): ${what}`).join("; ")}. When someone is looking for exactly that kind of tool, answer their question, suggest the matching one with its link in a sentence, and say it is made by the people behind Paymesh. Name well-known alternatives too if they ask for options. Otherwise never bring these up, and claim nothing about them beyond this list: no "best", no "only", no guesses about features.`;
