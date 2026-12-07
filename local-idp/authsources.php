<?php
/*
 * テストユーザー（パスワードはすべて "password"）
 * 「部署」「役職」「グループ」を SAML 属性として送る。
 * groups は複数値属性 → Cognito の custom:idp_groups に 1 本の文字列として入る。
 * グループ名は「IdP 側の名前」。アプリのロールへの変換は DynamoDB のマッピング（npm run seed）で行う。
 */
$config = array(
    'admin' => array('core:AdminPassword'),

    'example-userpass' => array(
        'exampleauth:UserPass',

        'alice:password' => array(
            'uid' => array('alice'),
            'email' => 'alice@company-a.example',
            'department' => 'sales',
            'title' => 'Sales Manager',
            'groups' => array('SG-Sales-Managers', 'SG-All-Employees'),
        ),
        'bob:password' => array(
            'uid' => array('bob'),
            'email' => 'bob@company-a.example',
            'department' => 'sales',
            'title' => 'Sales Staff',
            'groups' => array('SG-All-Employees'),
        ),
        'carol:password' => array(
            'uid' => array('carol'),
            'email' => 'carol@company-a.example',
            'department' => 'engineering',
            'title' => 'IT Administrator',
            'groups' => array('SG-IT-Admins', 'SG-All-Employees'),
        ),
        'dave:password' => array(
            'uid' => array('dave'),
            'email' => 'dave@company-a.example',
            'department' => 'engineering',
            'title' => 'Engineer',
            // アプリ用のグループに一切入っていない人 → ロールなし → 何もできない（fail closed の確認用）
            'groups' => array('SG-Unrelated'),
        ),
    ),
);
