<?php
/*
 * SP（= Cognito）の登録。
 * ★ NameID を「永続的な値」にするのが重要。
 *   SimpleSAMLphp の既定は transient（毎回ランダム）で、そのままだと
 *   Cognito はログインのたびに別ユーザー（CompanyA_<ランダム>）を作ってしまう。
 *   Entra ID なら既定の user.userprincipalname / persistent で問題ない。
 */
$metadata[getenv('SIMPLESAMLPHP_SP_ENTITY_ID')] = array(
    'AssertionConsumerService' => getenv('SIMPLESAMLPHP_SP_ASSERTION_CONSUMER_SERVICE'),
    'NameIDFormat' => 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    'simplesaml.nameidattribute' => 'email',
    'simplesaml.attributes' => true,
);
