export const vModal = {
  mounted(el: HTMLDialogElement) {
    el.showModal();
  },
  beforeUnmount(el: HTMLDialogElement) {
    el.close();
  },
};
