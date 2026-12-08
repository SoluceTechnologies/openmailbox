Pod::Spec.new do |s|
  s.name           = 'NotificationSound'
  s.version        = '1.0.0'
  s.summary        = 'Notification sound picker and converter for Open Mailbox'
  s.description    = 'Notification sound picker and converter for Open Mailbox'
  s.author         = 'Open Mailbox'
  s.homepage       = 'https://openmailbox.eu'
  s.license        = 'AGPL-3.0-only'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = '**/*.{h,m,mm,swift}'
end
