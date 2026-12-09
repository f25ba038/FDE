/** 業務ルール違反を表すエラー。API 層で code を見て HTTP ステータスに変換する。 */
export class DomainError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
  }
}
