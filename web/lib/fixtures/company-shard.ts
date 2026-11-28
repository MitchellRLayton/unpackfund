/**
 * One packed company shard, the way `companies/s/0b8.json` publishes it.
 *
 * The four entries are the real payloads of release `2026-11-27.1` for the ids that
 * pack into shard `0b8`: three SEC operating companies (two SPACs and a China-domiciled
 * biotech, so the fixture carries a decided country) and one OpenFIGI share line, so an
 * `f_` id and a `null` ticker are exercised too. Only `as_of` is re-stamped — to the
 * contract test's release — because release paths are built from the descriptor's stamp;
 * everything else is copied from the live company records (release `2026-11-27.1`,
 * whose shard body this is the shape of; no release publishes a packed shard yet).
 *
 * It is a `CompanyShardDocument`, not a convenience object: the test reads it through
 * the same `loadCompany` path the app uses, and hashes it with the descriptor it builds.
 */

import type { CompanyShardDocument } from "../types";

export const COMPANY_SHARD: CompanyShardDocument = {
  schema_version: 1,
  kind: "company_shard",
  as_of: "2026-10-30.1",
  shard: "0b8",
  companies: {
    c_0001792267: {
      name: "Burning Rock Biotech Ltd.",
      ticker: "BNR",
      country: "KY",
      funds: [["PGJ", 3]],
    },
    c_0002082119: {
      name: "KRAKACQUISITION CORP",
      ticker: "KRAQU",
      country: "KY",
      funds: [
        ["MERFX", 2],
        ["WCFIX", 2],
      ],
    },
    c_0002122392: {
      name: "Pelican Acquisition II Corp",
      ticker: "PLCI",
      country: "KY",
      funds: [
        ["RNMN", 98],
        ["PGLSX", 1],
      ],
    },
    f_03d632536ebfc151: {
      name: "PROGRIT Inc",
      ticker: null,
      funds: [["ISCF", 2]],
    },
  },
};
