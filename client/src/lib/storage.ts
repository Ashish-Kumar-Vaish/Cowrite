let accessToken: string | null = null;

export const storage = {
  getToken(): string | null {
    return accessToken;
  },

  setToken(token: string | null) {
    accessToken = token;
  },

  removeToken() {
    accessToken = null;
  },
};
