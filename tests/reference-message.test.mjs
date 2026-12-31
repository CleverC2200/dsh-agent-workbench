import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { outputFiles } = await build({
  entryPoints: ['./src/page-interaction/reference-message.tsx'],
  jsx: 'automatic',
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  external: ['react'],
});
const module = { exports: {} };
new Function('module', 'exports', 'require', outputFiles[0].text)(module, module.exports, require);
const { mountReferenceMessages } = module.exports;

test('page labels occupy only their original range in the user-text document', () => {
  let rule, renderer;
  mountReferenceMessages({
    uiConversation: {
      userText: {
        register: (value) => {
          rule = value;
        },
      },
    },
    slots: {
      inject: (seat, register) => {
        assert.equal(seat, 'conversation.user.text.node');
        register();
      },
      register: (options, component) => {
        assert.equal(options.key, rule.id);
        renderer = component;
        return () => {};
      },
    },
  });
  const raw =
    '前文 @[客户甲](dsh-page:R123456abcdef) 分析库存 /stock @/workspace/proof.txt @Recall';
  const node = rule.match(raw, 0);
  assert.equal(renderer({ node }).props.children, '客户甲');
  assert.equal(raw.slice(node.start, node.end), '@[客户甲](dsh-page:R123456abcdef)');
  assert.equal(raw.slice(node.end), ' 分析库存 /stock @/workspace/proof.txt @Recall');
  assert.equal(rule.match(raw, node.end), undefined);
  assert.equal(rule.match('普通消息', 0), undefined);
});
