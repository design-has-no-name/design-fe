export const db = {
  payment: {
    async create(input: unknown) {
      return { id: "payment-id", input };
    },
  },
};
