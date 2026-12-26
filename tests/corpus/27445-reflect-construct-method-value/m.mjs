export class S {
  dispatch(a, b) {
    return a;
  }
  async go() {}
  values() {
    return [this.dispatch, this.go];
  }
}
