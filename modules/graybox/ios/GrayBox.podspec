Pod::Spec.new do |s|
  s.name           = 'GrayBox'
  s.version        = '1.0.0'
  s.summary        = 'A sample project summary'
  s.description    = 'A sample project description'
  s.author         = ''
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = {
    :ios => '16.4',
    :tvos => '16.4'
  }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  # Swift/Objective-C compatibility
  xcconfig = { 'DEFINES_MODULE' => 'YES' }
  # The build gate of GrayBox.authenticate: compiled in only when the pods are
  # installed with MOBIUM_GRAYBOX_BIOMETRICS=1, for a build made for testing.
  if ENV['MOBIUM_GRAYBOX_BIOMETRICS'] == '1'
    xcconfig['SWIFT_ACTIVE_COMPILATION_CONDITIONS'] = '$(inherited) MOBIUM_GRAYBOX_BIOMETRICS'
  end
  s.pod_target_xcconfig = xcconfig

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
