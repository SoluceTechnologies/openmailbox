Pod::Spec.new do |s|
  s.name           = 'MailTranslate'
  s.version        = '1.0.0'
  s.summary        = 'On-device translation for Open Mailbox'
  s.license        = 'AGPL-3.0-only'
  s.author         = 'Open Mailbox'
  s.homepage       = 'https://github.com/SoluceTechnologies/openmailbox'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/SoluceTechnologies/openmailbox' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.weak_frameworks = 'Translation'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }
  s.source_files = '**/*.swift'
end
