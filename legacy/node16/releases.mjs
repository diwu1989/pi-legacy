// Where the releases of this build are: shared by the build, which makes Pi look there, and the release command.

/** The repository whose GitHub releases Pi updates from. */
export const REPOSITORY = "diwu1989/pi-legacy";
export const PACKAGE_NAME = "@diwu1989/pi-legacy";

/** Read by Pi to find out about a newer version. Each release has this file, and GitHub redirects to the latest. */
export const LATEST_VERSION_FILE = "latest-version.json";
export const LATEST_VERSION_URL = `https://github.com/${REPOSITORY}/releases/latest/download/${LATEST_VERSION_FILE}`;

/** Must not start with `v`: upstream's workflows release Pi itself for such tags. */
export const tagOf = (version) => `pi-legacy-${version}`;

export const tarballOf = (version) => `diwu1989-pi-legacy-${version}.tgz`;

/** What `pi update` runs; Pi fills in `{version}`. */
export const SELF_UPDATE_COMMAND = `npm install -g --ignore-scripts https://github.com/${REPOSITORY}/releases/download/${tagOf("{version}")}/${tarballOf("{version}")}`;

/**
 * Release `revision` of this build of an upstream version, such as 1.12.0-node16.2. A later upstream version is newer
 * than every revision of an earlier one. Revision 0 is a local build: every release is newer.
 */
export const versionOf = (upstream, revision) => `${upstream}-node16.${revision}`;
