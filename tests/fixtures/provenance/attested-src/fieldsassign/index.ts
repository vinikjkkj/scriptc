export class Base {
  label: string | undefined;
  constructor(label: string) {
    this.label = label;
  }
}

export class Named extends Base {
  override label: string | undefined;
  describe(): string {
    return String(this.label);
  }
}
