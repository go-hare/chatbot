import fs from 'node:fs';
import path from 'node:path';

export const MAX_UPLOAD_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_UPLOAD_TOTAL_BYTES = 100 * 1024 * 1024;
export const MAX_UPLOAD_FILE_COUNT = 64;

const PROTECTED_IDP_EXACT_HOSTS = [
  'accounts.google.com',
  'myaccount.google.com',
  'accounts.youtube.com',
  'gds.google.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
  'idmsa.apple.com',
  'signin.aws.amazon.com',
  'duo.com',
];

const PROTECTED_IDP_WILDCARD_SUFFIXES = [
  '.okta.com',
  '.oktapreview.com',
  '.okta-emea.com',
  '.auth0.com',
  '.duosecurity.com',
  '.onelogin.com',
  '.pingidentity.com',
];

const PROTECTED_IDP_PUBLIC_HOSTS = [
  'developer.okta.com',
  'docs.okta.com',
  'help.okta.com',
  'support.okta.com',
  'status.okta.com',
  'docs.auth0.com',
  'developer.auth0.com',
  'help.auth0.com',
  'support.auth0.com',
  'community.auth0.com',
  'status.auth0.com',
];

const PROTECTED_PAYMENT_HOSTS = [
  'stripe.com',
  'm.stripe.network',
  'paypal.com',
  'paypalobjects.com',
  'adyen.com',
  'braintreegateway.com',
  'braintree-api.com',
  'js.checkout.com',
  'pay.checkout.com',
  'squareup.com',
  'squareupsandbox.com',
  'square.site',
  'klarna.com',
  'affirm.com',
  'pay.google.com',
  'payments.google.com',
  'wallet.google.com',
  'afterpay.com',
  'pay.amazon.com',
  'payments.amazon.com',
  'shopifycs.com',
  'shop.app',
  'checkout.shopify.com',
  'pay.weixin.qq.com',
  'alipay.com',
];

function extractNormalizedHostname(rawUrl: string): string {
  const current = rawUrl.trim();
  if (!current || current === 'null' || /^about:/i.test(current)) {
    return '';
  }
  try {
    const outer = new URL(current);
    const parsed =
      outer.protocol === 'blob:' ? new URL(outer.pathname) : outer;
    return parsed.hostname
      .replace(/^\[|\]$/g, '')
      .toLowerCase()
      .replace(/\.+$/, '')
      .replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function isProtectedIdentityProviderOriginUrl(rawUrl: string): boolean {
  const host = extractNormalizedHostname(rawUrl);
  if (
    !host ||
    PROTECTED_IDP_PUBLIC_HOSTS.some(
      (pub) => host === pub || host.endsWith(`.${pub}`)
    )
  ) {
    return false;
  }
  return (
    PROTECTED_IDP_EXACT_HOSTS.some(
      (exact) => host === exact || host.endsWith(`.${exact}`)
    ) ||
    PROTECTED_IDP_WILDCARD_SUFFIXES.some(
      (suffix) => host === suffix.slice(1) || host.endsWith(suffix)
    )
  );
}

export function isProtectedPaymentOriginUrl(rawUrl: string): boolean {
  const host = extractNormalizedHostname(rawUrl);
  if (!host) {
    return false;
  }
  return PROTECTED_PAYMENT_HOSTS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`)
  );
}

export function isProtectedAutomationUrl(rawUrl: string): boolean {
  return (
    isProtectedIdentityProviderOriginUrl(rawUrl) ||
    isProtectedPaymentOriginUrl(rawUrl)
  );
}

export interface ValidatedUploadFile {
  readonly path: string;
  readonly bytes: number;
}

export type UploadValidationResult =
  | {
      readonly ok: true;
      readonly files: readonly ValidatedUploadFile[];
      readonly totalBytes: number;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

export interface UploadValidationLimits {
  readonly maxFileCount?: number;
  readonly maxFileBytes?: number;
  readonly maxTotalBytes?: number;
}

export function validateUploadFiles(
  filePaths: readonly string[],
  limits?: UploadValidationLimits
): UploadValidationResult {
  if (!Array.isArray(filePaths)) {
    return { ok: false, reason: '上传文件列表格式无效。' };
  }

  const maxCount = Math.min(
    MAX_UPLOAD_FILE_COUNT,
    limits?.maxFileCount && limits.maxFileCount > 0
      ? limits.maxFileCount
      : MAX_UPLOAD_FILE_COUNT
  );
  const maxFileBytes = Math.min(
    MAX_UPLOAD_FILE_BYTES,
    limits?.maxFileBytes && limits.maxFileBytes > 0
      ? limits.maxFileBytes
      : MAX_UPLOAD_FILE_BYTES
  );
  const maxTotalBytes = Math.min(
    MAX_UPLOAD_TOTAL_BYTES,
    limits?.maxTotalBytes && limits.maxTotalBytes > 0
      ? limits.maxTotalBytes
      : MAX_UPLOAD_TOTAL_BYTES
  );

  if (filePaths.length > maxCount) {
    return {
      ok: false,
      reason: `单次最多选择 ${maxCount} 个文件（当前选择了 ${filePaths.length} 个）。`,
    };
  }

  const validated: ValidatedUploadFile[] = [];
  let totalBytes = 0;

  for (const rawPath of filePaths) {
    if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
      return { ok: false, reason: '存在空文件路径，已阻止上传。' };
    }
    const trimmed = rawPath.trim();
    if (trimmed.includes('\0') || !path.isAbsolute(trimmed)) {
      return { ok: false, reason: '上传文件路径必须是有效的绝对路径。' };
    }

    const normalized = path.resolve(trimmed);
    let lstat: fs.Stats | undefined;
    try {
      lstat = fs.lstatSync(normalized, { throwIfNoEntry: false });
    } catch {
      return {
        ok: false,
        reason: `无法读取待上传文件信息：${path.basename(normalized)}`,
      };
    }
    if (!lstat) {
      return {
        ok: false,
        reason: `待上传文件不存在：${path.basename(normalized)}`,
      };
    }
    if (lstat.isSymbolicLink() || !lstat.isFile()) {
      return {
        ok: false,
        reason: `出于安全限制，不允许上传符号链接或非常规文件：${path.basename(normalized)}`,
      };
    }

    let realPath: string;
    try {
      realPath = fs.realpathSync(normalized);
    } catch {
      return {
        ok: false,
        reason: `无法解析待上传文件的真实路径：${path.basename(normalized)}`,
      };
    }
    if (realPath !== normalized) {
      return {
        ok: false,
        reason: `出于安全限制，不允许通过符号链接目录上传文件：${path.basename(normalized)}`,
      };
    }

    if (lstat.size > maxFileBytes) {
      const mb = (maxFileBytes / (1024 * 1024)).toFixed(0);
      return {
        ok: false,
        reason: `文件 ${path.basename(normalized)} 超过单文件 ${mb} MiB 上限。`,
      };
    }

    totalBytes += lstat.size;
    if (totalBytes > maxTotalBytes) {
      const mb = (maxTotalBytes / (1024 * 1024)).toFixed(0);
      return {
        ok: false,
        reason: `本次选择文件总大小超过 ${mb} MiB 上限。`,
      };
    }

    validated.push({ path: normalized, bytes: lstat.size });
  }

  return { ok: true, files: validated, totalBytes };
}
