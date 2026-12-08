// Some Sources filter only by province, or not at all. Their Events have a Venue or an address as text.

/** Cape Town, its suburbs, and Venues whose names do not say "Cape Town" */
const CAPE_TOWN =
  /\b(?:cape town|labia|kirstenbosch|baxter|artscape|theatre on the bay|norval|steenberg|table view|athlone|somerset west|rondebosch|woodstock|observatory|sea point|green point|muizenberg|constantia|claremont|newlands|durbanville|bellville|v&a waterfront|kalk bay|fish hoek|simon['’]?s town|strandfontein|hout bay|noordhoek|kommetjie|milnerton|bloubergstrand|khayelitsha|langa|gugulethu|mitchells plain|camps bay|grandwest|guga s['’]thebe|masque|kenilworth|wynberg|parow|pinelands|tokai|strand|gordon['’]?s bay)\b/i;

/**
 * True when a Venue name or address is in Cape Town. Used only where the Source has no Cape Town filter of its
 * own (see README "Rules").
 */
export const inCapeTown = (text: string) => CAPE_TOWN.test(text);
