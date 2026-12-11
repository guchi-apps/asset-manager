import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
    ...nextVitals,
    ...nextTs,
    // eslint-plugin-react-hooks 7 で加わった React Compiler 由来のルール（#1910）。
    // 既存コードに94件の指摘が出るため、版を揃えたうえで無効にしている。
    // rules-of-hooks と exhaustive-deps は有効のまま。直すときは1ルールずつ "error" へ戻す。
    {
        rules: {
            "react-hooks/set-state-in-effect": "off",
            "react-hooks/incompatible-library": "off",
            "react-hooks/refs": "off",
            "react-hooks/preserve-manual-memoization": "off",
        },
    },
    // Override default ignores of eslint-config-next.
    globalIgnores([
        // Default ignores of eslint-config-next:
        ".next/**",
        "out/**",
        "build/**",
        "next-env.d.ts",
        "deploy_package/**",
        "check_db.js",
        "test-db.js",
        "debug-db.ts",
        "scripts/**",
        "public/**", // Sometimes SVGs cause issues
    ]),
]);

export default eslintConfig;
