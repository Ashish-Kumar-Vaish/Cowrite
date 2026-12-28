import {
  getVersions as apiGetVersions,
  restoreVersion as apiRestoreVersion,
  deleteVersion as apiDeleteVersion,
} from "./version.api";

export const versionService = {
  async getVersions(documentId: string) {
    return apiGetVersions(documentId);
  },

  async restoreVersion(id: string) {
    return apiRestoreVersion(id);
  },

  async deleteVersion(id: string) {
    return apiDeleteVersion(id);
  },
};
